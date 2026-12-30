# Rinnai SmartHome for Homebridge

Experimental plugin for Midea-compatible Rinnai AC units (type 0xac, LAN v2/v3). Requires Node 22+ and Homebridge 1.9+ on the same broadcast network as your units. Cloud-only models are unsupported.

Install from GitHub in the Homebridge terminal with npm install -g https://github.com/hondiddy/homebridge-rinnai-smarthome/archive/refs/heads/main.tar.gz on a standard global installation. Alternatively use the packaged release below. After installation use Plugins > Rinnai SmartHome > Settings for credentials. Enable Child Bridge in the plugin menu, save and restart. Scan the child bridge QR code in Apple Home using Add Accessory.

1. Copy the tgz to the Homebridge machine. In the Homebridge environment, run npm install -g ./homebridge-rinnai-smarthome-0.1.0.tgz using the same npm installation as Homebridge. For containers, use the persistent plugin directory and install locally there.
2. Restart Homebridge. Open the plugin settings, enter the email and password used by SmartHome and save. Restart again. Alternatively add this object to the platforms array in config.json.

    {"platform":"RinnaiSmartHome","name":"Rinnai","username":"YOUR_EMAIL","password":"YOUR_PASSWORD","interval":30}

3. Look for one thermostat per matched AC in Apple Home. If using a child bridge, pair that bridge first. After all units work, you can clear both login fields and restart. Cached units continue using LAN keys. Restore login details to discover additional units.

Protect config.json, cached accessories and backups. They can contain passwords or reusable device keys. The optional allowNetHome setting sends the same login to Midea NetHome Plus for additional key lookup. Leave it disabled unless you use those credentials there too.

Discovery runs at startup and hourly with credentials. If missing, check SmartHome ownership, email/password login, UDP broadcast access and LAN isolation. Regional API restrictions may prevent key retrieval. Cached accessories remain during outages. To re-pair a reset unit, remove its cached accessory in Homebridge and restart with login details.

HomeKit Heater Cooler provides power, Heat, Cool, Auto, vertical swing, fan speed and a single setpoint (16–30 C) shared by both thresholds. Activity is estimated from mode and temperature. Dry and Fan Only switches start the selected mode and switch off the unit when deselected. In these modes the main selector displays Auto as a placeholder. Auto Fan selects automatic speed (also 0 on the slider). Humidity is polled separately and appears only with valid readings. Upgrades from 0.1 replace the thermostat service. Review any scenes using the previous thermostat.

For development run npm install then npm test. Tests use simulated devices. See NOTICE for the upstream LAN and cloud implementation.

Each physical AC is one accessory. Dry, Fan Only, Auto Fan and humidity are linked to the primary Heater Cooler service. Apple Home determines the layout. If the controls are split, look for Show as Single Tile in that accessory’s settings. Dry and Fan Only remain switches, outside the native mode picker.
