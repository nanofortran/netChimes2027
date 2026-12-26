import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createBackup} from '../backup.mjs';

test('consistent online backup with WAL, private files, retention and failure cleanup',async t=>{
    const dir=fs.mkdtempSync(join(os.tmpdir(),'netchimes-backup-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const db=join(dir,'source.sqlite'),root=join(dir,'backups'),config=join(dir,'config');
    fs.writeFileSync(config,'private test fixture',{mode:0o600});
    const source=new DatabaseSync(db);
    t.after(()=>source.close());
    source.exec('PRAGMA journal_mode=WAL; CREATE TABLE t(v TEXT); INSERT INTO t VALUES(\'test\');');
    const first=await createBackup({db,root,files:{'server.env':config},keep:2});
    assert.equal(fs.statSync(first).mode&0o777,0o700);
    assert.equal(fs.statSync(join(first,'netchimes.sqlite')).mode&0o777,0o600);
    assert.equal(fs.statSync(join(first,'server.env')).mode&0o777,0o600);
    assert(!fs.existsSync(join(first,'netchimes.sqlite-wal')));
    assert(!fs.existsSync(join(first,'netchimes.sqlite-shm')));
    const copy=new DatabaseSync(join(first,'netchimes.sqlite'),{readOnly:true});
    try{assert.equal(copy.prepare('SELECT v FROM t').get().v,'test');}finally{copy.close();}
    source.exec("INSERT INTO t VALUES('second')");
    await new Promise(r=>setTimeout(r,5));
    await createBackup({db,root,files:{'server.env':config},keep:2});
    await new Promise(r=>setTimeout(r,5));
    const latest=await createBackup({db,root,files:{'server.env':config},keep:2});
    assert(!fs.existsSync(first));assert(fs.existsSync(latest));assert.equal(fs.readdirSync(root).length,2);
    await assert.rejects(createBackup({db,root,files:{'bad':join(dir,'missing')},keep:1}));
    assert.equal(fs.readdirSync(root).length,2);
    const symlink=join(dir,'link');fs.symlinkSync(config,symlink);
    await assert.rejects(createBackup({db,root,files:{'bad':symlink}}));
    assert.equal(fs.readdirSync(root).length,2);
});
