import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {enrollGateway} from '../enrollment.mjs';
import {enrollmentRecord} from '../config.mjs';
test('enrollment requires HTTPS and sends only invitation, ID and digest',async()=>{
    const config={gatewayId:randomUUID(),gatewayKey:randomBytes(32).toString('hex')};
    const invitation=randomBytes(32).toString('base64url');
    await assert.rejects(enrollGateway(config,{url:'http://localhost/enroll',invitation}),/Invalid enrollment/);
    const transport=(url,opts,cb)=>{
        assert.equal(opts.rejectUnauthorized,true);assert.equal(url.pathname,'/enroll');
        const req=new EventEmitter();
        req.end=body=>{const record=JSON.parse(body);assert.deepEqual(record,{...enrollmentRecord(config),invitation});assert(!body.includes(config.gatewayKey));const res=new EventEmitter();res.statusCode=200;cb(res);res.emit('data',Buffer.from(JSON.stringify({gateway_id:config.gatewayId,already_enrolled:false})));res.emit('end');req.emit('close');};
        return req;
    };
    assert.equal((await enrollGateway(config,{url:'https://example.invalid/enroll',invitation},transport)).already_enrolled,false);
});
