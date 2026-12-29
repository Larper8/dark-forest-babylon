import { DarkForestGame } from './game.js';

const ui = {
  loadingOverlay: document.getElementById('loadingOverlay'),
  titleScreen: document.getElementById('titleScreen'),
  pauseScreen: document.getElementById('pauseScreen'),
  hud: document.getElementById('hud'),
  startBtn: document.getElementById('startBtn'),
  resumeBtn: document.getElementById('resumeBtn'),
  restartPauseBtn: document.getElementById('restartPauseBtn'),
  pauseBtn: document.getElementById('pauseBtn'),
  audioBtn: document.getElementById('audioBtn'),
  audioOnIcon: document.getElementById('audioOnIcon'),
  audioOffIcon: document.getElementById('audioOffIcon'),
  flashlightBtn: document.getElementById('flashlightBtn'),
  sprintBtn: document.getElementById('sprintBtn'),
  joystickZone: document.getElementById('joystickZone'),
  joystickBase: document.getElementById('joystickBase'),
  joystickThumb: document.getElementById('joystickThumb'),
  lookZone: document.getElementById('lookZone'),
};

const canvas = document.getElementById('renderCanvas');
new DarkForestGame(canvas, ui);
