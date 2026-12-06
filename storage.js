const fs = require('node:fs/promises');
const path = require('node:path');
async function databaseTls(env) {
 const ca=env.DATABASE_CA?env.DATABASE_CA.replace(/\\n/g,'\n'):await fs.readFile(path.join(__dirname,'certs','prod-ca-2021.crt'),'utf8');
 return {rejectUnauthorized:true,ca};
}

// One active game server. A new database owner fences writes from the previous one.
async function openStore(env = process.env) {
 if (env.DATABASE_URL) {
  const {Client} = require('pg');
  const url = new URL(env.DATABASE_URL);
  for (const key of ['sslmode','sslcert','sslkey','sslrootcert']) url.searchParams.delete(key);
  const client = new Client({connectionString:url.toString(), ssl:await databaseTls(env), connectionTimeoutMillis:10000, query_timeout:10000});
  let broken=false, revision;
  client.on('error',()=>{broken=true;});
  await client.connect();
  try {
   await client.query('CREATE SCHEMA IF NOT EXISTS onecard_private');
   await client.query('REVOKE ALL ON SCHEMA onecard_private FROM PUBLIC');
   await client.query('CREATE TABLE IF NOT EXISTS onecard_private.state (id integer PRIMARY KEY CHECK(id=1), revision bigint NOT NULL, payload jsonb NOT NULL)');
   await client.query("INSERT INTO onecard_private.state VALUES (1,0,'null'::jsonb) ON CONFLICT DO NOTHING");
   const result=await client.query('UPDATE onecard_private.state SET revision=revision+1 WHERE id=1 RETURNING revision,payload');
   revision=result.rows[0].revision;
   return { initial:result.rows[0].payload, mode:'postgres',
    async save(payload){
     if(broken)throw Error('Database connection unavailable');
     const r=await client.query('UPDATE onecard_private.state SET payload=$1,revision=revision+1 WHERE id=1 AND revision=$2 RETURNING revision',[JSON.stringify(payload),revision]);
     if(r.rowCount!==1)throw Error('Another server owns this database');
     revision=r.rows[0].revision;
    }, async close(){await client.end();}
   };
  }catch(e){await client.end();throw e;}
 }
 if(env.NODE_ENV==='production')throw Error('DATABASE_URL is required in production');
 const file=path.resolve(env.STATE_FILE||'data/state.json');
 await fs.mkdir(path.dirname(file),{recursive:true});
 let initial=null;try{initial=JSON.parse(await fs.readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
 return {initial,mode:'file',async save(payload){const temp=file+'.tmp';await fs.writeFile(temp,JSON.stringify(payload),{mode:0o600});await fs.rename(temp,file);},async close(){}};
}
module.exports={openStore,databaseTls};
