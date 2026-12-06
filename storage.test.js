const {test}=require('node:test');
const assert=require('node:assert/strict');
const {X509Certificate}=require('node:crypto');
const {databaseTls}=require('./storage');
test('database TLS trusts the supplied Supabase CA while enforcing verification',async()=>{
 const ssl=await databaseTls({});const cert=new X509Certificate(ssl.ca);
 assert.equal(ssl.rejectUnauthorized,true);assert.equal(cert.ca,true);
 assert.match(cert.subject,/Supabase Root 2021 CA/);
 assert.ok(cert.verify(cert.publicKey));
 assert.ok(Date.now()>Date.parse(cert.validFrom)&&Date.now()<Date.parse(cert.validTo));
 const custom=await databaseTls({DATABASE_CA:ssl.ca.replace(/\r?\n/g,'\\n')});
 assert.equal(new X509Certificate(custom.ca).fingerprint256,cert.fingerprint256);
 assert.equal(custom.rejectUnauthorized,true);
});
