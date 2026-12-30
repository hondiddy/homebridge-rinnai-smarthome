import test from 'node:test';
import assert from 'node:assert/strict';
import hap from 'hap-nodejs';
import {bind} from './index.js';
test('HomeKit modes, temperature, offline recovery', async () => {
  const {Service,Characteristic:C} = hap;
  const service = new Service.HeaterCooler('Office');
  const controls={dry:new C.On(),fan:new C.On(),auto:new C.On()};
  const state = {fanSpeed:102,power:false,mode:2,targetTemperature:22,currentTemperature:25};
  let offline = false;
  const unit = bind(service,C,{
    refresh(){if(offline) throw Error(); return state},
    apply(patch){return Object.assign(state,patch)}
  },()=>{},controls);
  const mode = service.getCharacteristic(C.TargetHeaterCoolerState);
  await unit.run();
  assert.equal(mode.value,2);
  await service.getCharacteristic(C.Active).handleSetRequest(1);
  for(const v of [1,2,0]){
    await mode.handleSetRequest(v);
    assert.equal(state.mode,[1,4,2][v]);
    assert.equal(state.power,true);
  }
  await controls.dry.handleSetRequest(true);
  assert.equal(state.mode,3);
  await controls.fan.handleSetRequest(true);
  assert.equal(state.mode,5);
  assert.equal(controls.dry.value,false);
  await service.getCharacteristic(C.RotationSpeed).handleSetRequest(60);
  assert.equal(state.fanSpeed,60);
  await service.getCharacteristic(C.SwingMode).handleSetRequest(1);
  assert.equal(state.swingVertical,true);
  await service.getCharacteristic(C.Active).handleSetRequest(0);
  await service.getCharacteristic(C.CoolingThresholdTemperature).handleSetRequest(24);
  assert.equal(state.power,false);
  assert.equal(state.targetTemperature,24);
  offline=true;
  await assert.rejects(unit.run());
  offline=false;
  await unit.run();
  assert.equal(mode.statusCode,0);
});
import {Platform} from './index.js';
import {MideaLanDiscovery,MideaCloudClient,MideaLanAcDevice} from './midea.js';
import {EventEmitter} from 'node:events';
test('only paired account units register, once each', async t=>{
  t.mock.method(MideaLanAcDevice.prototype,"readHumidity",async()=>55);
  const api = new EventEmitter();
  const added=[];
  Object.assign(api,{hap,platformAccessory:class extends hap.Accessory {context={}},
    registerPlatformAccessories:(_,__,items)=>added.push(...items)});
  const devices=['11','12','13'].map(id=>({name:'Unit '+id,id,type:'0xac',version:3}));
  t.mock.method(MideaLanDiscovery.prototype,'discover',async()=>devices);
  t.mock.method(MideaCloudClient.prototype,'login',async()=>{});
  t.mock.method(MideaCloudClient.prototype,'listAppliances',async()=>devices.slice(0,2));
  t.mock.method(MideaCloudClient.prototype,'getTokenKeyCandidates',async()=>[{token:'00',key:'00'}]);
  t.mock.method(MideaLanAcDevice.prototype,'refresh',async function(){return this.state});
  const p=new Platform(console,{username:'test',password:'example'},api);
  t.after(()=>api.emit('shutdown'));
  await p.scan();
  clearTimeout(p.timer);
  await p.scan();
  await new Promise(resolve=>setImmediate(resolve));
  for(const a of added) {
    const ac = a.getService(hap.Service.HeaterCooler);
    assert.ok(ac.isPrimaryService);
    assert.equal(ac.linkedServices.length,4);
    for(const id of ['dry','fan','autoFan'])
      assert.ok(ac.linkedServices.includes(a.getServiceById(hap.Service.Switch,id)));
    assert.ok(ac.linkedServices.includes(a.getService(hap.Service.HumiditySensor)));
  }
  assert.deepEqual(added.map(a=>a.context.device.id),['11','12']);
});

test('SmartHome routes login to the assigned regional host',async()=>{
  const cloud=new MideaCloudClient('test@example.com','example');
  const url='https://mp-jp-prod.appsmb.com/mas/v5/app/proxy?alias=';
  cloud.apiRequest=async(endpoint,payload,auth)=>{
    assert.equal(endpoint,'/v1/unitcenter/router/user/name');
    assert.equal(auth,false);
    assert.equal(payload.clientSrc,8);
    assert.equal(payload.clientType,8);
    assert.match(payload.userName,/^[a-f0-9]{64}$/);
    return {masUrl:url};
  };
  await cloud.resolveRegion();
  assert.equal(cloud.apiUrl,url);
  cloud.apiRequest=async()=>({masUrl:url.replace('.com/', '.com.example.org/')});
  await assert.rejects(cloud.resolveRegion(),/Unexpected/);
});
test('malformed replies do not count as live status',async()=>{
  const device=new MideaLanAcDevice({token:'',key:''});
  device.sendLocalCommand=async()=>Buffer.from([0xc0]);
  await assert.rejects(device.refresh(),/Invalid AC status/);
});
import {parseHumidity,humidityQuery} from './midea.js';
test('humidity queries and sensor validity',()=>{
  assert.equal(humidityQuery('group').toString('hex'),'aa11ac00000000000003412101450001a2f5');
  assert.equal(parseHumidity([193,0,0,69,54]),54);
  assert.equal(parseHumidity([177,1,21,0,0,1,48]),48);
  for (const invalid of [0,101,255,undefined]) assert.equal(parseHumidity([193,0,0,69,invalid]),undefined);
});
