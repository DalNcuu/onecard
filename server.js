const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, randomInt, scryptSync, timingSafeEqual } = require('node:crypto');
const rooms = new Map(), users = new Map();
const {openStore}=require('./storage');
let store=null, healthy=true, pending=Promise.resolve();
function snapshot(){return {version:1,rooms:[...rooms].map(([id,r])=>[id,{...r,password:r.password?.toString('base64')??null}]),users:[...users].map(([token,u])=>[token,{id:u.id,name:u.name,room:u.room,lastSeen:u.lastSeen}])};}
function restore(data){
 if(!data)return;if(data.version!==1||!Array.isArray(data.rooms)||!Array.isArray(data.users))throw Error('Unsupported saved state');
 rooms.clear();users.clear();for(const [id,r] of data.rooms)rooms.set(id,{...r,password:r.password?Buffer.from(r.password,'base64'):null});
 for(const [token,u] of data.users)users.set(token,{...u,streams:new Set(),lastSeen:Date.now()});
}
function serialize(fn){const job=pending.then(fn);pending=job.catch(()=>{});return job;}
async function save(){if(store){try{await store.save(snapshot());}catch(e){healthy=false;console.error('State save failed; writes stopped:',e.code||e.name);throw Error('저장 서버 연결이 끊겼어요. 잠시 후 다시 접속해 주세요.');}}}
const limits=new Map();
function allowed(key,max){const now=Date.now();let bucket=limits.get(key);if(!bucket||now>bucket.until){bucket={count:0,until:now+60000};limits.set(key,bucket);}return ++bucket.count<=max;}
const suits = ['♠','♥','♦','♣'];
const fail = message => { throw new Error(message); };
function publicRoom(r) { return { id:r.id, title:r.title, locked:!!r.password, players:r.members.filter(m=>m.role==='player').length, spectators:r.members.filter(m=>m.role==='spectator').length, max:r.max, playing:!!r.game&&!r.game.winner }; }
function view(u) {
 const r=rooms.get(u.room); if(!r) return {rooms:[...rooms.values()].map(publicRoom), me:u.id};
 const g=r.game;
 return {me:u.id,room:{...publicRoom(r),host:r.host,members:r.members.map(m=>({id:m.id,name:[...users.values()].find(u=>u.id===m.id)?.name,role:m.role,ready:m.ready,count:g?.hands[m.id]?.length??0})),game:g?{top:g.top,turn:g.order[g.index],direction:g.direction,debt:g.debt,winner:g.winner,notice:g.notice,hand:g.hands[u.id]??[],called:g.called}:null}};
}
function broadcast(){for(const u of users.values()) for(const res of u.streams) res.write(`data: ${JSON.stringify(view(u))}\n\n`);}
function leave(u){const r=rooms.get(u.room);u.room=null;if(!r)return;r.members=r.members.filter(m=>m.id!==u.id);if(r.game&&!r.game.winner&&r.game.order.includes(u.id)){r.game=null;for(const m of r.members)m.ready=false;}if(!r.members.length)rooms.delete(r.id);else if(r.host===u.id)r.host=(r.members.find(m=>m.role==='player')??r.members[0]).id;}
function deck(){const d=suits.flatMap(suit=>Array.from({length:13},(_,i)=>({id:suit+(i+1),suit,rank:i+1})));for(let i=d.length-1;i>0;i--){const j=randomInt(i+1);[d[i],d[j]]=[d[j],d[i]];}return d;}
function draw(g,id,n){for(let i=0;i<n;i++){if(!g.deck.length){g.deck=g.discard.splice(0);for(let j=g.deck.length-1;j>0;j--){const k=randomInt(j+1);[g.deck[j],g.deck[k]]=[g.deck[k],g.deck[j]];}}if(!g.deck.length)break;g.hands[id].push(g.deck.pop());}g.called=g.called.filter(x=>x!==id);}
function next(g,steps=1){g.index=(g.index+g.direction*steps+g.order.length*steps)%g.order.length;}
function action(u,a){
 let r=rooms.get(u.room),m=r?.members.find(m=>m.id===u.id);
 if(a.type==='leave'){leave(u);return;}
 if(a.type==='create'||a.type==='join'){
  if(r)fail('현재 방에서 먼저 나가 주세요.');
  if(a.type==='create'){
   const title=String(a.title||'').trim().slice(0,40);if(!title)fail('방 제목을 입력해 주세요.');if(rooms.size>=100)fail('생성 가능한 방이 가득 찼어요.');
   const password=String(a.password||'');if(password.length>64)fail('비밀번호는 64자 이내로 입력해 주세요.');
   const salt=randomUUID();r={id:randomUUID(),title,max:[2,3,4].includes(Number(a.max))?Number(a.max):4,salt,password:password?scryptSync(password,salt,32):null,host:u.id,members:[],game:null};rooms.set(r.id,r);
  }else{r=rooms.get(a.id);if(!r)fail('이미 닫힌 방이에요.');if(r.password&&!timingSafeEqual(r.password,scryptSync(String(a.password||'').slice(0,64),r.salt,32)))fail('비밀번호가 맞지 않아요.');}
  const role=a.type==='create'?'player':a.role==='spectator'?'spectator':'player';
  if(role==='player'&&(r.game&&!r.game.winner||r.members.filter(m=>m.role==='player').length>=r.max))fail('플레이어 입장이 불가능해요. 관전으로 입장해 주세요.');
  if(role==='spectator'&&r.members.filter(m=>m.role==='spectator').length>=10)fail('관전석이 가득 찼어요.');
  r.members.push({id:u.id,role,ready:false});u.room=r.id;return;
 }
 if(!r||!m)fail('방에 먼저 입장해 주세요.');
 if(a.type==='role'){
  if(r.game&&!r.game.winner)fail('게임이 끝난 뒤 자리를 변경할 수 있어요.');
  const role=m.role==='player'?'spectator':'player';if(r.members.filter(x=>x.role===role).length>=(role==='player'?r.max:10))fail('빈자리가 없어요.');m.role=role;m.ready=false;r.game=null;return;
 }
 if(a.type==='ready'){if(m.role!=='player'||r.game&&!r.game.winner)fail('지금은 준비 상태를 바꿀 수 없어요.');m.ready=!m.ready;return;}
 if(a.type==='start'){
  if(r.host!==u.id)fail('방장만 시작할 수 있어요.');if(r.game&&!r.game.winner)fail('이미 게임 중이에요.');
  const p=r.members.filter(x=>x.role==='player');if(p.length<2||p.some(x=>x.id!==r.host&&!x.ready))fail('플레이어 2명 이상과 모든 참가자의 준비가 필요해요.');
  const d=deck(),hands={};for(const x of p){hands[x.id]=d.splice(0,7);x.ready=false;}
  r.game={deck:d,hands,top:d.pop(),discard:[],order:p.map(x=>x.id),index:0,direction:1,debt:0,winner:null,notice:'게임 시작! 첫 번째 플레이어의 차례입니다.',called:[]};return;
 }
 const g=r.game;if(!g||g.winner||m.role!=='player')fail('진행 중인 게임의 플레이어만 사용할 수 있어요.');
 if(a.type==='call'){if(g.hands[u.id].length!==1)fail('카드가 한 장 남았을 때 외쳐 주세요.');if(!g.called.includes(u.id))g.called.push(u.id);g.notice=`${u.name}: 원카드!`;return;}
 if(g.order[g.index]!==u.id)fail('아직 내 차례가 아니에요.');
 if(a.type==='draw'){draw(g,u.id,g.debt||1);g.debt=0;g.notice=`${u.name}님이 카드를 뽑았어요.`;next(g);return;}
 if(a.type!=='play')fail('알 수 없는 요청이에요.');
 const h=g.hands[u.id],i=h.findIndex(c=>c.id===a.card);if(i<0)fail('손패에 없는 카드예요.');const c=h[i];
 if(c.suit!==g.top.suit&&c.rank!==g.top.rank)fail('무늬 또는 숫자가 같은 카드를 내 주세요.');if(g.debt&&![1,2].includes(c.rank))fail('공격 카드로 방어하거나 카드를 뽑아 주세요.');
 h.splice(i,1);g.discard.push(g.top);g.top=c;g.called=g.called.filter(x=>x!==u.id);g.notice=`${u.name}님이 ${c.suit}${label(c.rank)} 카드를 냈어요.`;
 if(!h.length){g.winner=u.id;g.notice=`${u.name}님 승리!`;return;}
 if(c.rank===1)g.debt+=3;if(c.rank===2)g.debt+=2;if(c.rank===12)g.direction*=-1;next(g,c.rank===11?2:1);
}
function label(n){return ({1:'A',11:'J',12:'Q',13:'K'})[n]||n;}
const server=http.createServer(async(req,res)=>{
 const url=new URL(req.url,'http://localhost');
 res.setHeader('X-Content-Type-Options','nosniff');
 res.setHeader('Referrer-Policy','no-referrer');
 res.setHeader('X-Frame-Options','DENY');
 try{
  if(url.pathname==='/healthz'){res.writeHead(healthy?200:503,{'Content-Type':'application/json'});return res.end(JSON.stringify({ok:healthy}));}
  if(!healthy){res.writeHead(503,{'Content-Type':'application/json'});return res.end(JSON.stringify({error:'저장 서버에 연결할 수 없어요. 잠시 후 다시 접속해 주세요.'}));}
  if(req.method==='POST'){
   if(!['/api/session','/api/action'].includes(url.pathname)){res.writeHead(404);return res.end();}
   if(req.headers.origin&&req.headers.origin!==`http://${req.headers.host}`&&req.headers.origin!==`https://${req.headers.host}`){res.writeHead(403);return res.end();}
   // Render supplies X-Forwarded-For. Use only the nearest proxy's appended address.
   const ip=process.env.RENDER?String(req.headers['x-forwarded-for']||req.socket.remoteAddress).split(',').at(-1).trim():req.socket.remoteAddress;
   if(!allowed('request:'+ip,180)||url.pathname==='/api/session'&&!allowed('session:'+ip,15)){res.writeHead(429,{'Content-Type':'application/json','Retry-After':'60'});return res.end(JSON.stringify({error:'요청이 너무 많아요. 1분 뒤 다시 시도해 주세요.'}));}
   const chunks=[];let bytes=0;for await(const chunk of req){bytes+=chunk.length;if(bytes>8192)fail('요청이 너무 커요.');chunks.push(chunk);}const a=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');
   if(!a||typeof a!=='object'||Array.isArray(a))fail('잘못된 요청이에요.');
   const result=await serialize(async()=>{
    if(!healthy)fail('저장 서버를 확인하고 있어요.');
    let u=users.get(req.headers.authorization?.replace('Bearer ',''));
    if(url.pathname==='/api/session'){const name=String(a.name||'').trim().slice(0,16);if(!name)fail('닉네임을 입력해 주세요.');if(users.size>=1000)fail('접속자가 많아요. 잠시 후 다시 시도해 주세요.');const token=randomUUID();u={id:randomUUID(),name,room:null,streams:new Set(),lastSeen:Date.now()};users.set(token,u);await save();return {token};}
    if(!u){const error=Error('접속이 만료됐어요. 닉네임으로 다시 입장해 주세요.');error.status=401;throw error;}
    if(a.type==='join'&&!allowed('join:'+u.id,15))fail('입장 시도가 너무 많아요. 1분 뒤 다시 시도해 주세요.');
    u.lastSeen=Date.now();action(u,a);await save();broadcast();return {ok:true};
   });
   res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(result));
  }
  if(url.pathname==='/api/me'){const u=users.get(req.headers.authorization?.replace('Bearer ',''));res.writeHead(u?200:401,{'Content-Type':'application/json','Cache-Control':'no-store'});return res.end(JSON.stringify({ok:!!u}));}
  if(url.pathname==='/api/events'){
   await pending;
   const u=users.get(url.searchParams.get('token'));if(!u){res.writeHead(401);return res.end();}
   if(!healthy){res.writeHead(503);return res.end();}if(u.streams.size>=3){res.writeHead(429);return res.end();}
   res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'});u.streams.add(res);u.lastSeen=Date.now();res.write(`data: ${JSON.stringify(view(u))}\n\n`);req.on('close',()=>{u.streams.delete(res);u.lastSeen=Date.now();});return;
  }
  const files={'/':'index.html','/app.js':'app.js','/style.css':'style.css'};const file=files[url.pathname];if(!file){res.writeHead(404);return res.end();}res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript; charset=utf-8':file.endsWith('.css')?'text/css; charset=utf-8':'text/html; charset=utf-8');res.end(fs.readFileSync(path.join(__dirname,'public',file)));
 }catch(e){res.writeHead(e.status||(!healthy?503:400),{'Content-Type':'application/json'});res.end(JSON.stringify({error:e instanceof SyntaxError?'잘못된 요청이에요.':e.message}));}
});
const timer=setInterval(()=>{serialize(async()=>{if(!healthy)return;let changed=false;for(const [token,u]of users){if(u.streams.size){for(const res of u.streams)res.write(': heartbeat\n\n');}else if(Date.now()-u.lastSeen>120000){leave(u);users.delete(token);changed=true;}}if(changed){await save();broadcast();}for(const [key,b]of limits)if(Date.now()>b.until)limits.delete(key);}).catch(()=>{});},15000);timer.unref();
async function start(){store=await openStore();restore(store.initial);server.listen(Number(process.env.PORT)||3000,'0.0.0.0',()=>console.log(`원카드: http://localhost:${server.address().port} (${store.mode})`));}
if(require.main===module){start().catch(e=>{console.error('서버 시작 실패. DB 설정과 연결을 확인하세요.',e.code||e.name);process.exit(1);});
 for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>{healthy=false;clearInterval(timer);server.close();for(const u of users.values())for(const res of u.streams)res.end();pending.finally(async()=>{await store?.close();process.exit(0);});setTimeout(()=>process.exit(1),10000).unref();});
}
module.exports={server,rooms,users,action,view,snapshot,restore};
