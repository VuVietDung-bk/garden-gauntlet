async function transaction(pool,work){
  const client=await pool.connect();let releaseError;
  try{await client.query('BEGIN');const result=await work(client);await client.query('COMMIT');return result;}
  catch(error){try{await client.query('ROLLBACK');}catch(e){releaseError=e;}throw error;}
  finally{client.release(releaseError);}
}
const lock=(client,name)=>client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',[name]);
module.exports={transaction,lock};
