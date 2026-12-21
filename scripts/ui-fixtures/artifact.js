// Optional isolated evidence directory for a new acceptance run.
const fs=require('node:fs'),path=require('node:path');
module.exports=function artifact(original){
 if(!process.env.GG_QA_OUT_DIR)return original;
 const destination=path.join(process.env.GG_QA_OUT_DIR,path.basename(original));
 fs.mkdirSync(path.dirname(destination),{recursive:true});return destination;
};
