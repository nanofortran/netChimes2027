import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

const quote = value => "'" + value.replaceAll("'", "'\"'\"'") + "'";
function sandbox(t){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'netchimes-rollback-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const app=path.join(dir,'app'),bin=path.join(dir,'bin'),log=path.join(dir,'systemctl.log');
    fs.mkdirSync(path.join(app,'releases'),{recursive:true});
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin,'systemctl'),'#!/bin/sh\nprintf "%s\\n" "$*" >> '+quote(log)+'\n',{mode:0o755});
    const old=path.join(app,'releases','release.old'),next=path.join(app,'releases','release.new');
    for(const release of [old,next]){
        fs.mkdirSync(release,{mode:0o755});
        fs.writeFileSync(path.join(release,'gateway.mjs'),'// example');
        fs.writeFileSync(path.join(release,'package.json'),'{}');
    }
    fs.symlinkSync(next,path.join(app,'current'));
    fs.symlinkSync(old,path.join(app,'previous'));
    const state=path.join(dir,'gateway.local.json');
    fs.writeFileSync(state,'{"identity":"untouched"}',{mode:0o600});
    // Exercise the actual rollback logic on private temp directories. Only
    // redirect the fixed installation path, systemctl and root-owner check;
    // do not touch /opt, systemd, or any real gateway credentials.
    const script=fs.readFileSync(new URL('../rollback.sh',import.meta.url),'utf8')
        .replace('APP=/opt/netchimes-gateway','APP='+quote(app))
        .replace('export PATH=/usr/local/bin:/usr/bin:/sbin:/bin','export PATH='+quote(bin+':/usr/local/bin:/usr/bin:/sbin:/bin'))
        .replace('[[ $EUID == 0 ]]','[[ $EUID == "$EUID" ]]')
        .replaceAll(')" == 0 ]]',')" == "$EUID" ]]')
        .replaceAll(')" == 0 &&',')" == "$EUID" &&');
    const local=path.join(dir,'rollback.sh');fs.writeFileSync(local,script);
    return {app,old,next,state,log,run:()=>spawnSync('bash',[local],{encoding:'utf8'})};
}
test('rollback restores retained release, remembers displaced release, and preserves configuration',{skip:process.platform!=='linux'},t=>{
    const x=sandbox(t), result=x.run();
    assert.equal(result.status,0,result.stderr);
    assert.equal(fs.realpathSync(path.join(x.app,'current')),x.old);
    assert.equal(fs.realpathSync(path.join(x.app,'previous')),x.next);
    assert.equal(fs.readFileSync(x.state,'utf8'),'{"identity":"untouched"}');
    assert.equal(fs.readFileSync(x.log,'utf8'),'stop netchimes-gateway.service\nstart netchimes-gateway.service\n');
    assert.equal(x.run().status,0);
    assert.equal(fs.realpathSync(path.join(x.app,'current')),x.next);
    assert.equal(fs.realpathSync(path.join(x.app,'previous')),x.old);
});
test('rollback rejects a missing or out-of-tree prior release without stopping service',{skip:process.platform!=='linux'},t=>{
    const x=sandbox(t), link=path.join(x.app,'previous');
    fs.unlinkSync(link);
    assert.notEqual(x.run().status,0);
    fs.symlinkSync(path.dirname(x.app),link);
    assert.notEqual(x.run().status,0);
    assert.equal(fs.realpathSync(path.join(x.app,'current')),x.next);
    assert(!fs.existsSync(x.log));
});
