import { DarkForestGame } from './game.js';

const ui = {
  loadingOverlay: document.getElementById('loadingOverlay'),
  titleScreen: document.getElementById('titleScreen'),
  pauseScreen: document.getElementById('pauseScreen'),
  endScreen: document.getElementById('endScreen'),
  hud: document.getElementById('hud'),
  fearOverlay: document.getElementById('fearOverlay'),
  startBtn: document.getElementById('startBtn'),
  resumeBtn: document.getElementById('resumeBtn'),
  restartPauseBtn: document.getElementById('restartPauseBtn'),
  retryBtn: document.getElementById('retryBtn'),
  pauseBtn: document.getElementById('pauseBtn'),
  audioBtn: document.getElementById('audioBtn'),
  audioOnIcon: document.getElementById('audioOnIcon'),
  audioOffIcon: document.getElementById('audioOffIcon'),
  flashlightBtn: document.getElementById('flashlightBtn'),
  sprintBtn: document.getElementById('sprintBtn'),
  interactPrompt: document.getElementById('interactPrompt'),
  statusToast: document.getElementById('statusToast'),
  lanternText: document.getElementById('lanternText'),
  pauseLanterns: document.getElementById('pauseLanterns'),
  batteryFill: document.getElementById('batteryFill'),
  staminaFill: document.getElementById('staminaFill'),
  joystickZone: document.getElementById('joystickZone'),
  joystickBase: document.getElementById('joystickBase'),
  joystickThumb: document.getElementById('joystickThumb'),
  lookZone: document.getElementById('lookZone'),
  endEyebrow: document.getElementById('endEyebrow'),
  endTitle: document.getElementById('endTitle'),
  endSubtitle: document.getElementById('endSubtitle'),
  endStats: document.getElementById('endStats'),
};

const canvas = document.getElementById('renderCanvas');
new DarkForestGame(canvas, ui);
