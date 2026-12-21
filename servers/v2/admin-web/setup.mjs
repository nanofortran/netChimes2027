import {parseArgs} from 'node:util';
import {createAuth} from './auth.mjs';
try{
    const {values}=parseArgs({options:{file:{type:'string'}}});
    if(!values.file)throw Error();
    const password=await createAuth(values.file);
    console.log('Save this generated administrator password securely; it is displayed only once:');
    console.log(password);
}catch{
    console.error('Setup failed. Specify a new private authentication file; existing files are never overwritten.');
    process.exitCode=1;
}
