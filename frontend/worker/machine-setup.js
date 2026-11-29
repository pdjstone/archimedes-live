/**
 * Puts a machine configuration (shared/machines.js) into the emulator's FS:
 * its config files, CMOS and ROMs, and the boot commands for software.
 */

import { putDataAtPath, putUrlAtPath } from './fsutil.js'
import { canBootFrom, makeCmos, romYear } from './cmos.js'
import { roDirname } from './hostfs.js'
import { buildExtnRom, EXTNROM_MAX_SIZE } from './extnrom.js'
import { OS_NAMES, SUPPORT_MODULES } from '../shared/machines.js'
import { emit } from '../shared/rpc.js'
import { Notice, NoticeError, reasonFor } from '../shared/notices.js'

const CLICK_ICON_BASIC = 'DQAKDd4gYiUgMTAyNA0AFCnImSAiV2ltcF9Jbml0aWFsaXNlIiwzMTAsJjRiNTM0MTU0LCIiDQAeCiFiJT0tMg0AKB/ImSAiV2ltcF9HZXRXaW5kb3dJbmZvIiwsYiUNADIN3iBtc2clIDIwDQA8E2ljb25ubyU9YiUhODgtMQ0ARgxtc2clITg9NA0AUA5tc2clITEyPS0yDQBaE21zZyUhMTY9aWNvbm5vJQ0AZCvImSAiV2ltcF9TZW5kTWVzc2FnZSIsNixtc2clLC0yLGljb25ubyUN/w==';

// `software` is the catalogue, for looking up softwareMeta's dependencies
export function getAutobootScript(softwareMeta, software) {

  let bootCmd = '';
  if ('depends' in softwareMeta) {
    for (let dep of softwareMeta['depends']) {
      console.log(`Getting autoboot script for ${softwareMeta['id']}'s dependency ${dep}`);
      bootCmd += getAutobootScript(software[dep], software);
    }
  }
  if ('autoboot' in softwareMeta) {
    bootCmd += softwareMeta['autoboot'] + '\n';
  }
  if ('app-path' in softwareMeta) {
    let appPath;
    if ('archive' in softwareMeta) { // will be unpacked to HostFS
      appPath = `HostFS:$.${softwareMeta['app-path']}`;
    } else if ('disc' in softwareMeta) {
      appPath = `ADFS::0.$.${softwareMeta['app-path']}`;
    } else {
      return '';
    }
    let dirPath = roDirname(appPath);
    bootCmd += `filer_run ${dirPath}\nfiler_run ${appPath}\n`;
    if (softwareMeta['click-icon']) { 
      console.log('auto-click iconbar icon'); 
      putDataAtPath(Uint8Array.fromBase64(CLICK_ICON_BASIC), '/hostfs/click_icon,ffb');
      bootCmd += "filer_run HostFS:$.click_icon\n";
    }
  }
  
  return bootCmd;
}

export function putConfigFile(machineConfig) {
  let configName = machineConfig.getMachineType();
  let machineConfigFileData = machineConfig.getMachineConfigFile();
  let configPath = '/configs/' + configName + '.cfg';
  console.log('Creating machine config file at', configPath);
  //console.log(machineConfigFileData);
  putDataAtPath(machineConfigFileData, configPath);
  let arcCfgFileData = machineConfig.getArcConfigFile();
  console.log('Creating arc.cfg');
  //console.log(arcCfgFileData);
  putDataAtPath(arcCfgFileData, 'arc.cfg');
}

export function putCmosFile(machineConfig) {
  let cmosPath = machineConfig.getMachineCmosPath();
  let cmosName = machineConfig.getCmosName();
  let bootFs = machineConfig.autoboot ? 'hostfs' : null;
  if (bootFs && !canBootFrom(cmosName, bootFs)) {
    console.warn(`${cmosName} can't boot from ${bootFs}`);
    emit('notice', {id: Notice.AUTOBOOT_NEEDS_RISC_OS_3, params: {
      machine: machineConfig.getMachineName(), os: OS_NAMES[machineConfig.getOs()] ?? machineConfig.getOs()}});
    bootFs = null;
  }
  let year = romYear(machineConfig.getOs());
  let screenPages = screenSizePages(machineConfig, cmosName);
  console.log(`cmos path=${cmosPath} cmos name=${cmosName} boot=${bootFs ?? 'none'} year=${year} screen=${screenPages}`);
  putDataAtPath(makeCmos(cmosName, {bootFs, year, screenPages}), cmosPath);
}

/*With ScreenSize 0 the screen only gets what the boot mode needs (160K), and
  outside the desktop it can't grow: the free memory belongs to the program
  running (e.g. BASIC), so MODE 28 (300K) and 31 (240K) give "Bad screen mode".
  Machines with 4MB or more reserve 320K, enough for every mode. Only RISC OS 3,
  where the CMOS location has been checked. Their pages are 32K*/
function screenSizePages(machineConfig, cmosName) {
  if (!cmosName.startsWith('riscos3') || machineConfig.getMemory() < 4096)
    return 0;
  return 320 / 32;
}


export async function loadRoms(machineConfig) {
  let romUrls = machineConfig.getRomUrls();
  try {
    for (const [fsPath, romUrl] of Object.entries(romUrls)) {
      await putUrlAtPath(romUrl, fsPath);
    }
  } catch (e) {
    throw new NoticeError(Notice.ROMS_FAILED, {machine: machineConfig.getMachineName(), reason: reasonFor(e)});
  }
}

/*Build the support ROM from the machine's modules (getSupportModules), which
  come with the code in extnrom/, and put it where the emulator reads it at
  every reset (rom_load_arc_support_extrom)*/
export async function putExtnRom(machineConfig) {
  let names = machineConfig.getSupportModules();
  if (!names.length)
    return;
  try {
    let modules = await Promise.all(names.map(async name => {
      let url = new URL('extnrom/' + SUPPORT_MODULES[name].file, import.meta.url);
      let response = await fetch(url);
      if (!response.ok)
        throw new Error(`${url}: ${response.status} ${response.statusText}`.trim());
      return new Uint8Array(await response.arrayBuffer());
    }));
    let rom = buildExtnRom(modules);
    if (rom.length > EXTNROM_MAX_SIZE)
      throw new Error(`the support ROM is ${rom.length} bytes, more than ${EXTNROM_MAX_SIZE}`);
    console.log(`support ROM: ${names.join(', ')} (${rom.length} bytes)`);
    putDataAtPath(rom, 'roms/arcrom_ext');
  } catch (e) {
    throw new NoticeError(Notice.ROMS_FAILED, {machine: machineConfig.getMachineName(), reason: reasonFor(e)});
  }
}
