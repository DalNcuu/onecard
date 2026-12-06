const {test}=require('node:test');
const assert=require('node:assert/strict');
const {rooms,users,action,view,server,snapshot,restore}=require('./server');
const {openStore}=require('./storage');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
function user(id){const u={id,name:id,streams:new Set()};users.set(id,u);return u;}
test('password, capacities, spectator privacy and game authorization',()=>{
 rooms.clear();users.clear();const a=user('a'),b=user('b'),s=user('s');
 action(a,{type:'create',title:'test',password:'secret',max:2});
 assert.throws(()=>action(b,{type:'join',id:a.room,password:'wrong'}),/비밀번호/);
 action(b,{type:'join',id:a.room,password:'secret'});
 assert.throws(()=>action(s,{type:'join',id:a.room,password:'secret'}),/불가능/);
 action(s,{type:'join',id:a.room,password:'secret',role:'spectator'});
 assert.throws(()=>action(a,{type:'start'}),/준비/);
 action(b,{type:'ready'});action(a,{type:'start'});
 assert.equal(view(a).room.game.hand.length,7);assert.deepEqual(view(s).room.game.hand,[]);
 assert.equal(JSON.stringify(view(s)).includes('hands'),false);
 assert.throws(()=>action(s,{type:'draw'}),/플레이어/);
 assert.throws(()=>action(b,{type:'draw'}),/차례/);
 const g=rooms.get(a.room).game;g.top={id:'♠5',suit:'♠',rank:5};g.hands.a=[{id:'♠2',suit:'♠',rank:2},{id:'♥4',suit:'♥',rank:4}];
 action(a,{type:'play',card:'♠2'});assert.equal(g.debt,2);assert.equal(g.order[g.index],'b');
 action(b,{type:'draw'});assert.equal(g.hands.b.length,9);assert.equal(g.debt,0);
 action(a,{type:'leave'});assert.equal(rooms.get(b.room).host,'b');assert.equal(rooms.get(b.room).game,null);
});
test('spectator seats stop at ten',()=>{
 rooms.clear();users.clear();const a=user('host');action(a,{type:'create',title:'Seats'});
 for(let i=0;i<10;i++)action(user('spectator'+i),{type:'join',id:a.room,role:'spectator'});
 assert.throws(()=>action(user('overflow'),{type:'join',id:a.room,role:'spectator'}),/가득/);
});
test('HTTP serves application and session API',async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{const base=`http://127.0.0.1:${server.address().port}`;const html=await fetch(base);assert.equal(html.status,200);assert.match(await html.text(),/ONECARD/);
 const session=await fetch(base+'/api/session',{method:'POST',body:JSON.stringify({name:'테스터'})});const {token}=await session.json();assert.ok(token);
 const created=await fetch(base+'/api/action',{method:'POST',headers:{Authorization:`Bearer ${token}`},body:JSON.stringify({type:'create',title:'테스트 방'})});assert.equal(created.status,200);
 assert.equal(view(users.get(token)).room.members[0].name,'테스터');
 const bad=await fetch(base+'/api/action',{method:'POST',body:'{}'});assert.equal(bad.status,401);
 assert.equal((await fetch(base+'/api/me')).status,401);
 assert.equal((await fetch(base+'/api/me',{headers:{Authorization:`Bearer ${token}`}})).status,200);
 assert.equal((await fetch(base+'/healthz')).status,200);
 const wrong=await fetch(base+'/api/action',{method:'POST',headers:{Origin:'https://other.example'},body:'{}'});assert.equal(wrong.status,403);
 let limited;for(let i=0;i<16;i++)limited=await fetch(base+'/api/session',{method:'POST',body:JSON.stringify({name:'접속'})});assert.equal(limited.status,429);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
test('restart restores protected room, exact hands and session tokens',async()=>{
 rooms.clear();users.clear();const a=user('a'),b=user('b');action(a,{type:'create',title:'복구',password:'secret'});action(b,{type:'join',id:a.room,password:'secret'});action(b,{type:'ready'});action(a,{type:'start'});
 const before=JSON.parse(JSON.stringify(view(a)));
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'onecard-test-'));const env={STATE_FILE:path.join(dir,'state.json')};
 try{const store=await openStore(env);await store.save(snapshot());await store.close();rooms.clear();users.clear();const reopened=await openStore(env);restore(reopened.initial);
 assert.deepEqual(view(users.get('a')),before);assert.equal(users.get('a').streams.size,0);
 assert.throws(()=>action(user('intruder'),{type:'join',id:users.get('a').room,password:'bad',role:'spectator'}),/비밀번호/);
 await reopened.close();}finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('production refuses ephemeral storage',async()=>{
 await assert.rejects(()=>openStore({NODE_ENV:'production'}),/DATABASE_URL/);
});
