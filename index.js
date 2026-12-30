import { MideaCloudClient, MideaLanDiscovery, MideaLanAcDevice } from './midea.js';

const plugin = 'homebridge-rinnai-smarthome';
const alias = 'RinnaiSmartHome';
export default api => api.registerPlatform(plugin, alias, Platform);

export class Platform {
  cached = new Map();
  active = new Map();
  constructor(log, config, api) {
    Object.assign(this, { log, config, api });
    api.on('didFinishLaunching', () => this.scan());
    api.on('shutdown', () => {
      this.stopped = true;
      clearTimeout(this.timer);
      for (const unit of this.active.values()) clearInterval(unit.timer);
    });
  }
  configureAccessory(a) {
    this.cached.set(a.UUID, a);
  }
  async scan() {
    let stage = "LAN discovery";
    try {
      const local = await new MideaLanDiscovery().discover();
      for (const a of this.cached.values()) {
        const d = a.context.device;
        const match = local.find(x => x.id === d.id);
        if (match && match.ip !== d.ip) {
          d.ip = match.ip;
          this.api.updatePlatformAccessories([a]);
        }
        this.attach(a);
      }
      const {username, password, allowNetHome} = this.config;
      if (!username || !password) {
        if (!this.cached.size) this.log.warn('Enter your SmartHome email and password in plugin settings.');
        return;
      }
      const cloud = new MideaCloudClient(username.trim(), password);
      cloud.allowNetHome = allowNetHome === true;
      stage = 'SmartHome login';
      await cloud.login();
      stage = 'appliance lookup';
      const acs = (await cloud.listAppliances()).filter(x => x.type === '0xac');
      this.log.info(`SmartHome returned ${acs.length} ACs. Found ${local.length} on the LAN.`);
      if (!acs.length) this.log.warn('No SmartHome AC units found on this account.');
      for (const ac of acs) {
        const uuid = this.api.hap.uuid.generate(plugin + ac.id);
        if (this.cached.has(uuid)) continue;
        const lan = local.find(x => x.id === ac.id || (x.sn && x.sn !== 'Unknown' && x.sn === ac.sn));
        if (!lan) {
          this.log.warn(ac.name + ' was not discovered on the LAN. Check network isolation.');
          continue;
        }
        try {
          const keys = lan.version === 3 ? await cloud.getTokenKeyCandidates(ac.id) : [{token:'',key:''}];
          let device;
          for (const {token,key} of keys) {
            const d = {...lan, name:ac.name, modelNumber:ac.modelNumber, token,key};
            try {
              await new MideaLanAcDevice(d).refresh();
              device = d;
              break;
            } catch {}
          }
          if (!device) throw Error();
          if (this.stopped) return;
          const a = new this.api.platformAccessory(ac.name, uuid);
          a.context.device = device;
          this.attach(a);
          this.api.registerPlatformAccessories(plugin, alias, [a]);
          this.configureAccessory(a);
        } catch {
          this.log.warn(ac.name + ' could not be paired. Check LAN access and cloud key availability.');
        }
      }
    } catch (error) {
      const code = error.message?.match(/(?:API error |HTTP )\d+/)?.[0];
      this.log.warn(stage + " failed" + (code ? " (" + code + ")" : "") + ".");
      for (const a of this.cached.values()) this.attach(a);
    } finally {
      if (!this.stopped && this.config.username && this.config.password)
        this.timer = setTimeout(() => this.scan(), 3600000);
    }
  }
  attach(a) {
    if (this.stopped || this.active.has(a.UUID)) return;
    const d = a.context.device;
    const {Service:S,Characteristic:C} = this.api.hap;
    a.getService(S.AccessoryInformation).setCharacteristic(C.Manufacturer,'Rinnai')
      .setCharacteristic(C.Model,d.modelNumber || 'SmartHome AC').setCharacteristic(C.SerialNumber,d.id);
    const old = a.getService(S.Thermostat);
    if (old) a.removeService(old);
    const service = a.getService(S.HeaterCooler) || a.addService(S.HeaterCooler,d.name);
    service.setPrimaryService(true);
    // Preserve service identities and Apple Home names across upgrades.
    function link(child) {
      if (child && !service.linkedServices.includes(child)) service.addLinkedService(child);
    }
    function toggle(label,id) {
      const name = d.name + ' ' + label;
      const sw = a.getServiceById(S.Switch,id) || a.addService(S.Switch,name,id);
      if (!sw.testCharacteristic(C.ConfiguredName)) sw.addCharacteristic(C.ConfiguredName).updateValue(name);
      link(sw);
      return sw.getCharacteristic(C.On);
    }
    const controls = {dry:toggle('Dry','dry'), fan:toggle('Fan Only','fan'),
      auto:toggle('Auto Fan','autoFan')};
    const device = new MideaLanAcDevice(d);
    const unit = bind(service,C,device, () => this.log.warn(d.name + ' is unreachable.'),controls);
    this.active.set(a.UUID,unit);
    let online = false, nextHumidity = 0;
    let sensor = a.getService(S.HumiditySensor);
    link(sensor);
    const poll = async () => {
      try {
        await unit.run();
        if (!online) this.log.info(d.name + ' responded to a live status request.');
        online = true;
      } catch {
        online = false;
        sensor?.getCharacteristic(C.CurrentRelativeHumidity).updateValue(new Error('AC unavailable'));
        return;
      }
      if (Date.now() < nextHumidity || this.stopped) return;
      nextHumidity = Date.now() + 60000;
      const rh = await device.readHumidity();
      if (this.stopped) return;
      if (rh === undefined) {
        if (!sensor) nextHumidity = Date.now() + 1800000;
        if (!unit.missing) this.log.warn(d.name + ' returned no valid humidity reading.');
        unit.missing = true;
        sensor?.getCharacteristic(C.CurrentRelativeHumidity).updateValue(new Error('Humidity unavailable'));
        return;
      }
      if (!sensor) sensor = a.addService(S.HumiditySensor,d.name + ' Humidity');
      link(sensor);
      sensor.updateCharacteristic(C.CurrentRelativeHumidity,rh);
      if (!unit.reported || unit.missing) this.log.info(d.name + ' humidity ' + rh + '%');
      unit.reported = true;
      unit.missing = false;
    };
    poll().catch(()=>this.log.warn(d.name + ' sensor update failed.'));
    unit.timer = setInterval(()=>poll().catch(()=>this.log.warn(d.name + ' sensor update failed.')),
      Math.max(10,Number(this.config.interval)||30)*1000);
  }
}

export function bind(service,C,device,warn,{dry,fan,auto}) {
  const get = type => service.getCharacteristic(type);
  const active = get(C.Active);
  const target = get(C.TargetHeaterCoolerState);
  const current = get(C.CurrentHeaterCoolerState);
  const room = get(C.CurrentTemperature);
  const speed = get(C.RotationSpeed);
  const swing = get(C.SwingMode);
  const temps = [get(C.HeatingThresholdTemperature),get(C.CoolingThresholdTemperature)];
  for (const temp of temps) {
    if (temp.value < 16 || temp.value > 30) temp.updateValue(22);
    temp.setProps({minValue:16,maxValue:30,minStep:1});
    temp.onSet(v => run(()=>({targetTemperature:Math.round(v)})));
  }
  let queue = Promise.resolve(), offline = false;
  function run(change) {
    const job = queue.then(async () => {
      try {
        let s = await device.refresh();
        const patch = change?.(s);
        if (patch) s = await device.apply(patch);
        const {power,mode,currentTemperature:t,targetTemperature:set} = s;
        active.updateValue(+power);
        target.updateValue(mode===4 ? 1 : mode===2 ? 2 : 0);
        const heating = (mode===4 || mode===1) && t<set;
        const cooling = (mode===2 || mode===1) && t>set;
        current.updateValue(!power ? 0 : heating ? 2 : cooling ? 3 : 1);
        for (const temp of temps) temp.updateValue(Math.max(16,Math.min(30,Math.round(set))));
        room.updateValue(t);
        speed.updateValue(s.fanSpeed>100 ? 0 : s.fanSpeed);
        swing.updateValue(+!!s.swingVertical);
        dry.updateValue(power && mode===3);
        fan.updateValue(power && mode===5);
        auto.updateValue(s.fanSpeed>100);
      } catch {
        if (!offline) warn();
        offline = true;
        for (const c of [active,target,current,room,speed,swing,dry,fan,auto,...temps])
          c.updateValue(new Error('AC unavailable'));
        throw Error('AC unavailable');
      }
      offline = false;
    });
    queue = job.catch(() => {});
    return job;
  }
  active.onSet(v=>run(s=>({power:!!v,mode:s.mode||1})));
  target.onSet(v=>run(()=>({mode:[1,4,2][v]})));
  for (const [control,mode] of [[dry,3],[fan,5]]) {
    control.onSet(v=>run(s=>v ? {power:true,mode} : s.mode===mode ? {power:false} : null));
  }
  speed.onSet(v=>run(()=>({fanSpeed:Math.round(v)||102})));
  auto.onSet(v=>run(s=>({fanSpeed:v ? 102 : s.fanSpeed>100 ? 60 : s.fanSpeed})));
  swing.onSet(v=>run(()=>({swingVertical:!!v})));
  return {run};
}
