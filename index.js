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
    const service = a.getService(S.Thermostat) || a.addService(S.Thermostat);
    const unit = bind(service,C,new MideaLanAcDevice(d), () => this.log.warn(d.name + ' is unreachable.'));
    this.active.set(a.UUID,unit);
    let online = false;
    const poll = () => unit.run().then(() => {
      if (!online) this.log.info(d.name + ' responded to a live status request.');
      online = true;
    }).catch(() => { online = false; });
    poll();
    unit.timer = setInterval(poll, Math.max(10,Number(this.config.interval)||30)*1000);
  }
}

export function bind(service,C,device,warn) {
  const target = service.getCharacteristic(C.TargetHeatingCoolingState);
  const temp = service.getCharacteristic(C.TargetTemperature);
  if (temp.value < 16 || temp.value > 30) temp.updateValue(22);
  temp.setProps({minValue:16,maxValue:30,minStep:1});
  const current = service.getCharacteristic(C.CurrentHeatingCoolingState);
  const room = service.getCharacteristic(C.CurrentTemperature);
  let queue = Promise.resolve(), offline = false;
  function run(change) {
    const job = queue.then(async () => {
      try {
        let s = await device.refresh();
        if (change) s = await device.apply(change);
        const mode = !s.power ? 0 : s.mode === 4 ? 1 : s.mode === 2 ? 2 : 3;
        target.updateValue(mode);
        temp.updateValue(Math.max(16, Math.min(30,Math.round(s.targetTemperature))));
        room.updateValue(s.currentTemperature);
        current.updateValue(mode === 3 ? (s.mode !== 1 || s.currentTemperature === s.targetTemperature
          ? 0 : s.currentTemperature > s.targetTemperature ? 2 : 1) : mode);
      } catch {
        if (!offline) warn();
        offline = true;
        for (const c of [target,temp,current,room]) c.updateValue(new Error('AC unavailable'));
        throw Error('AC unavailable');
      }
      offline = false;
    });
    queue = job.catch(() => {});
    return job;
  }
  target.onSet(v => run(v === 0 ? {power:false} : {power:true,mode:[0,4,2,1][v]}));
  temp.onSet(v => run({targetTemperature:Math.round(v)}));
  return {run};
}
