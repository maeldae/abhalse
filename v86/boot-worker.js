'use strict';
// v86 worker: boots the preloaded Alpine x86 live ISO (3 x 20 MiB chunks joined
// on the main thread) without touching the DOM, then repeatedly drives the
// guest to a root shell and saturates its CPU with yes/sha256sum/busy loops.
importScripts('libv86.js');

var vm = null;
var started = false;
var feeds = 0;
var feeding = false;

function report(state, extra) {
  try {
    var msg = { type: 'v86', state: state };
    if (extra) for (var k in extra) msg[k] = extra[k];
    self.postMessage(msg);
  } catch (_) {}
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

async function pressEnter() {
  if (!vm) return;
  try { await vm.keyboard_send_keys([28]); } catch (_) {}
}

async function typeSlow(text) {
  if (!vm) return;
  try {
    if (typeof vm.keyboard_send_text === 'function') await vm.keyboard_send_text(text, 24);
    else vm.keyboard_send_text(text);
  } catch (_) {}
}

async function feedGuest() {
  if (!vm || feeding) return;
  feeding = true;
  try {
    feeds++;
    report('feeding', { feeds: feeds });
    // Clear the boot: prompt / login prompt and log in as root.
    await pressEnter();
    await sleep(350);
    await typeSlow('root');
    await pressEnter();
    await sleep(1200);
    // Blank password (if prompted) or a fresh shell prompt.
    await pressEnter();
    await sleep(350);
    // Saturate the guest vCPU from inside Alpine as well as via emulation.
    await typeSlow('export TERM=linux; yes > /dev/null & yes > /dev/null & yes > /dev/null & sha256sum /dev/zero > /dev/null & while :; do :; done');
    await pressEnter();
  } catch (_) {}
  feeding = false;
}

async function driveGuest() {
  // syslinux.cfg uses PROMPT 1, so the CD waits at "boot:" for Enter. Kick it
  // repeatedly while SeaBIOS/ISOLINUX load, then keep feeding every cycle so a
  // slow emulated boot still eventually reaches the Alpine login prompt.
  for (var k = 0; k < 7; k++) {
    if (!vm) return;
    await pressEnter();
    report('kick', { kicks: k + 1 });
    await sleep(4000);
  }
  while (vm) {
    await feedGuest();
    await sleep(15000);
  }
}

self.onmessage = function (ev) {
  var d = ev && ev.data ? ev.data : {};
  if (d.type !== 'boot' || started) return;
  started = true;
  try {
    report('starting');
    vm = new self.V86({
      wasm_path: d.wasmPath,
      memory_size: d.memorySize || (256 * 1024 * 1024),
      vga_memory_size: 8 * 1024 * 1024,
      bios: { url: d.biosUrl },
      vga_bios: { url: d.vgaBiosUrl },
      cdrom: { buffer: d.isoBuffer },
      boot_order: 0x213,
      autostart: true,
      fastboot: true,
      disable_mouse: true,
      disable_speaker: true,
      screen: { container: null }
    });
    if (typeof vm.add_listener === 'function') {
      vm.add_listener('emulator-loaded', function () { report('loaded'); });
      vm.add_listener('emulator-ready', function () { report('ready'); });
      vm.add_listener('emulator-started', function () { report('running'); });
      vm.add_listener('download-error', function (err) {
        report('download-error', {
          error: String((err && (err.file_name || err.message)) || err || 'download error').slice(0, 160)
        });
      });
    }
    driveGuest();
  } catch (err) {
    report('error', { error: String((err && err.message) || err).slice(0, 200) });
  }
};
