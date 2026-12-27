// Disposable database only; exercise the same Eris room/unlock suite on JSONB.
const {Client}=require('pg'),{randomUUID}=require('node:crypto');
const {PostgresStore}=require('../db-postgres'),{suite}=require('./eris-rooms');
async function main(){const url=process.env.GG_TEST_PG_URL;if(!url)throw Error('Set GG_TEST_PG_URL to a disposable PostgreSQL instance');const ssl=process.env.GG_PG_SSL==='false'?false:{rejectUnauthorized:false},admin=new Client({connectionString:url,ssl});await admin.connect();const name='gg_eris_'+randomUUID().replaceAll('-','');let db;
 try{await admin.query('CREATE DATABASE '+name);const target=new URL(url);target.pathname='/'+name;db=new PostgresStore(target.href,{matchMax:5,avatarMax:200000});await db.init();await suite(db);console.log('ERIS POSTGRES PASS: shipped Eris profile, JSONB room/plan restore, engine award, host entitlement, mixed/gold rejection and atomic solo unlock.');}
 finally{await db?.close();await admin.query('DROP DATABASE IF EXISTS '+name+' WITH (FORCE)');await admin.end();}}
main().catch(e=>{console.error(e);process.exitCode=1;});
