import * as THREE from 'three';
import type { TheaterLayout } from '../layout';

export interface SpeakerNodes {
  frontLeft: THREE.PositionalAudio;
  frontRight: THREE.PositionalAudio;
  center: THREE.PositionalAudio;
  subwoofer: THREE.PositionalAudio;
  surroundLeft: THREE.PositionalAudio;
  surroundRight: THREE.PositionalAudio;
}

/**
 * Gera uma Impulse Response acústica de sala de cinema real (reflexões iniciais + cauda quente)
 */
export function createImpulseResponse(duration: number, decay: number, ctx: AudioContext): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.floor(sampleRate * duration);
  const impulse = ctx.createBuffer(2, length, sampleRate);
  const left = impulse.getChannelData(0);
  const right = impulse.getChannelData(1);

  // Reflexões iniciais discretas (paredes laterais e teto da sala de cinema)
  const earlyReflections = [
    { ms: 18, gainL: 0.45, gainR: 0.25 },
    { ms: 29, gainL: 0.22, gainR: 0.42 },
    { ms: 44, gainL: 0.34, gainR: 0.30 },
    { ms: 63, gainL: 0.24, gainR: 0.28 },
    { ms: 88, gainL: 0.18, gainR: 0.16 },
  ];

  // Filtro passa-baixas simples na geração para deixar a cauda de reverb quente (como carpete e poltronas)
  let lpL = 0;
  let lpR = 0;
  for (let i = 0; i < length; i++) {
    const t = i / length;
    const env = Math.pow(1 - t, decay);
    const whiteL = (Math.random() * 2 - 1) * env;
    const whiteR = (Math.random() * 2 - 1) * env;
    lpL = lpL * 0.55 + whiteL * 0.45;
    lpR = lpR * 0.55 + whiteR * 0.45;
    left[i] = lpL;
    right[i] = lpR;
  }

  for (const ref of earlyReflections) {
    const idx = Math.floor((ref.ms / 1000) * sampleRate);
    if (idx < length) {
      left[idx] += ref.gainL;
      right[idx] += ref.gainR;
    }
  }

  return impulse;
}

export class Spatial51AudioManager {
  private listener: THREE.AudioListener | null = null;
  private ctx: AudioContext | null = null;
  private splitter: ChannelSplitterNode | null = null;
  private masterCompressor: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;
  private distanceGain: GainNode | null = null;
  private airFilter: BiquadFilterNode | null = null;
  private convolver: ConvolverNode | null = null;
  private reverbGain: GainNode | null = null;
  private hallEchoGain: GainNode | null = null;
  private speakers: SpeakerNodes | null = null;
  private connectedVideos = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();
  private currentVideo: HTMLMediaElement | null = null;
  private isMuted = true;
  private volume = 1.0;
  private initialized = false;
  private lastDistance = -1;

  /**
   * Inicializa o AudioListener na câmera e monta o grafo 5.1 + eco de cinema na cena
   */
  public init(camera: THREE.Camera, scene: THREE.Scene, layout: TheaterLayout): THREE.AudioListener {
    if (!this.listener) {
      this.listener = new THREE.AudioListener();
      camera.add(this.listener);
      this.ctx = this.listener.context;

      // Filtro de absorção atmosférica (quanto mais longe da tela, mais suave nos agudos)
      this.airFilter = this.ctx.createBiquadFilter();
      this.airFilter.type = 'lowpass';
      this.airFilter.frequency.value = 18000;
      this.airFilter.Q.value = 0.5;

      // Ganho dinâmico pela distância do assento até a tela
      this.distanceGain = this.ctx.createGain();
      this.distanceGain.gain.value = 1.0;

      // Compressor Master suave para evitar distorção sem matar a diferença de volume por distância
      this.masterCompressor = this.ctx.createDynamicsCompressor();
      this.masterCompressor.threshold.value = -3;
      this.masterCompressor.knee.value = 12;
      this.masterCompressor.ratio.value = 2.2;
      this.masterCompressor.attack.value = 0.008;
      this.masterCompressor.release.value = 0.14;

      // Ganho Master para controle de volume e Mute limpo
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.isMuted ? 0.0 : this.volume;

      this.listener.gain.disconnect();
      this.listener.gain.connect(this.airFilter);
      this.airFilter.connect(this.distanceGain);
      this.distanceGain.connect(this.masterGain);
      this.masterGain.connect(this.masterCompressor);
      this.masterCompressor.connect(this.ctx.destination);

      // Channel Splitter de 6 canais para 5.1 Surround (L, R, C, LFE, SL, SR)
      this.splitter = this.ctx.createChannelSplitter(6);

      // Mistura L + R + C para alimentar a acústica (reverb + eco) da sala de cinema
      const hallMix = this.ctx.createGain();
      hallMix.gain.value = 0.55;
      this.splitter.connect(hallMix, 0);
      this.splitter.connect(hallMix, 1);
      this.splitter.connect(hallMix, 2);

      // 1. Reverb Convolver Acústico de Sala de Cinema (3.2s de reverberação quente)
      this.convolver = this.ctx.createConvolver();
      this.convolver.buffer = createImpulseResponse(3.2, 3.0, this.ctx);

      const reverbFilter = this.ctx.createBiquadFilter();
      reverbFilter.type = 'lowpass';
      reverbFilter.frequency.value = 4200;

      this.reverbGain = this.ctx.createGain();
      this.reverbGain.gain.value = 0.30;

      hallMix.connect(this.convolver);
      this.convolver.connect(reverbFilter);
      reverbFilter.connect(this.reverbGain);
      // Conecta direto no masterGain (depois do distanceGain) para o eco continuar perceptível mesmo no fundo da sala
      this.reverbGain.connect(this.masterGain);

      // 2. Eco de Parede Traseira (Slap-back de sala grande: ~95ms com filtro quente)
      const hallDelay = this.ctx.createDelay(0.5);
      hallDelay.delayTime.value = 0.095;

      const hallDelayFeedback = this.ctx.createGain();
      hallDelayFeedback.gain.value = 0.22;

      const hallEchoFilter = this.ctx.createBiquadFilter();
      hallEchoFilter.type = 'lowpass';
      hallEchoFilter.frequency.value = 2600;

      this.hallEchoGain = this.ctx.createGain();
      this.hallEchoGain.gain.value = 0.16;

      hallMix.connect(hallDelay);
      hallDelay.connect(hallEchoFilter);
      hallEchoFilter.connect(hallDelayFeedback);
      hallDelayFeedback.connect(hallDelay);
      hallEchoFilter.connect(this.hallEchoGain);
      this.hallEchoGain.connect(this.masterGain);

      // Monta os 6 alto-falantes virtuais 3D
      this.speakers = this.createSpeakers(scene, layout);
      this.initialized = true;
    } else {
      this.updatePositions(layout);
    }

    return this.listener;
  }

  private createSpeakers(scene: THREE.Scene, layout: TheaterLayout): SpeakerNodes {
    if (!this.listener || !this.ctx || !this.splitter) throw new Error('Audio não inicializado');
    const ctx = this.ctx;
    const splitter = this.splitter;
    const listener = this.listener;

    // refDistance menor (5m) + modelo inverse + HRTF para percepção clara de distância e direção ao sentar
    const makeSpeaker = (x: number, y: number, z: number, refDist = 5.5) => {
      const sp = new THREE.PositionalAudio(listener);
      sp.setRefDistance(refDist);
      sp.setRolloffFactor(1.25);
      sp.setDistanceModel('inverse');
      sp.panner.panningModel = 'HRTF';
      sp.position.set(x, y, z);
      scene.add(sp);
      return sp;
    };

    const { screen, room } = layout;

    // 1. Front Left (Canal 0)
    const fl = makeSpeaker(screen.center.x - screen.width / 2 - 1.5, screen.center.y, screen.center.z);
    const flGain = ctx.createGain(); flGain.gain.value = 0.9;
    splitter.connect(flGain, 0);
    fl.setNodeSource(flGain);

    // 2. Front Right (Canal 1)
    const fr = makeSpeaker(screen.center.x + screen.width / 2 + 1.5, screen.center.y, screen.center.z);
    const frGain = ctx.createGain(); frGain.gain.value = 0.9;
    splitter.connect(frGain, 1);
    fr.setNodeSource(frGain);

    // 3. Center (Canal 2 - Diálogos / Vozes + soma mono L/R para vídeos estéreo)
    const center = makeSpeaker(screen.center.x, screen.center.y, screen.center.z);
    const cGain = ctx.createGain(); cGain.gain.value = 1.15;
    splitter.connect(cGain, 2);
    const stereoCenterMix = ctx.createGain(); stereoCenterMix.gain.value = 0.25;
    splitter.connect(stereoCenterMix, 0);
    splitter.connect(stereoCenterMix, 1);
    stereoCenterMix.connect(cGain);
    center.setNodeSource(cGain);

    // 4. Subwoofer (Canal 3 - LFE + Baixas frequências de L e R)
    const sub = makeSpeaker(screen.center.x, 0.5, screen.center.z + 1.5, 6.5);
    const subFilter = ctx.createBiquadFilter();
    subFilter.type = 'lowpass';
    subFilter.frequency.value = 120; // 120 Hz crossover
    const subGain = ctx.createGain(); subGain.gain.value = 1.1;
    splitter.connect(subGain, 3);
    const bassMix = ctx.createGain(); bassMix.gain.value = 0.55;
    splitter.connect(bassMix, 0);
    splitter.connect(bassMix, 1);
    bassMix.connect(subFilter);
    subFilter.connect(subGain);
    sub.setNodeSource(subGain);

    // 5. Surround Left (Canal 4 + Delay e Bleed para faixas estéreo)
    const surrLeft = makeSpeaker(-room.width / 2 + 0.8, room.height * 0.7, room.depth * 0.45, 5.0);
    const slGain = ctx.createGain(); slGain.gain.value = 0.75;
    splitter.connect(slGain, 4);
    const slDelay = ctx.createDelay(); slDelay.delayTime.value = 0.045;
    const slBleed = ctx.createGain(); slBleed.gain.value = 0.22;
    splitter.connect(slDelay, 0); slDelay.connect(slBleed); slBleed.connect(slGain);
    surrLeft.setNodeSource(slGain);

    // 6. Surround Right (Canal 5 + Delay e Bleed para faixas estéreo)
    const surrRight = makeSpeaker(room.width / 2 - 0.8, room.height * 0.7, room.depth * 0.45, 5.0);
    const srGain = ctx.createGain(); srGain.gain.value = 0.75;
    splitter.connect(srGain, 5);
    const srDelay = ctx.createDelay(); srDelay.delayTime.value = 0.045;
    const srBleed = ctx.createGain(); srBleed.gain.value = 0.22;
    splitter.connect(srDelay, 1); srDelay.connect(srBleed); srBleed.connect(srGain);
    surrRight.setNodeSource(srGain);

    return {
      frontLeft: fl,
      frontRight: fr,
      center,
      subwoofer: sub,
      surroundLeft: surrLeft,
      surroundRight: surrRight,
    };
  }

  /**
   * Atualiza a acústica (volume direto, eco/reverb e absorção de agudos) conforme a distância da câmera/assento até a tela
   */
  public updateSeatAcoustics(camera: THREE.Camera, layout: TheaterLayout) {
    if (!this.ctx || !this.listener || !this.distanceGain || !this.reverbGain || !this.hallEchoGain || !this.airFilter) {
      return;
    }

    // Garante que o AudioListener 3D acompanhe exatamente a posição e rotação da câmera
    camera.updateMatrixWorld();
    this.listener.updateMatrixWorld(true);

    const dist = camera.position.distanceTo(layout.screen.center);
    if (Math.abs(dist - this.lastDistance) < 0.05) return;
    this.lastDistance = dist;

    // Normaliza a distância entre fileira da frente (~4m) e fundo da sala / visão geral (~room.depth * 1.15)
    const nearDist = 4.0;
    const farDist = Math.max(layout.room.depth * 1.15, 18.0);
    const t = Math.max(0, Math.min(1, (dist - nearDist) / (farDist - nearDist)));

    const now = this.ctx.currentTime;

    // Volume direto: mais alto e impactante na frente (1.35), mais baixo e distante no fundo (0.45)
    const targetDirect = 1.35 - t * 0.90;
    this.distanceGain.gain.setTargetAtTime(targetDirect, now, 0.08);

    // Reverb de cinema: presente na frente (0.24) e mais envolvente/espacial no fundo (0.46)
    const targetReverb = 0.24 + t * 0.22;
    this.reverbGain.gain.setTargetAtTime(targetReverb, now, 0.1);

    // Eco suave de sala grande: 0.12 na frente até 0.24 no fundo
    const targetEcho = 0.12 + t * 0.12;
    this.hallEchoGain.gain.setTargetAtTime(targetEcho, now, 0.1);

    // Absorção de ar nos agudos: 19 kHz na frente -> 8.5 kHz no fundo
    const targetFreq = 19000 - t * 10500;
    this.airFilter.frequency.setTargetAtTime(targetFreq, now, 0.1);
  }

  /**
   * Atualiza as posições dos alto-falantes se a sala ou tela mudar
   */
  public updatePositions(layout: TheaterLayout) {
    if (!this.speakers) return;
    const { screen, room } = layout;
    this.speakers.frontLeft.position.set(screen.center.x - screen.width / 2 - 1.5, screen.center.y, screen.center.z);
    this.speakers.frontRight.position.set(screen.center.x + screen.width / 2 + 1.5, screen.center.y, screen.center.z);
    this.speakers.center.position.set(screen.center.x, screen.center.y, screen.center.z);
    this.speakers.subwoofer.position.set(screen.center.x, 0.5, screen.center.z + 1.5);
    this.speakers.surroundLeft.position.set(-room.width / 2 + 0.8, room.height * 0.7, room.depth * 0.45);
    this.speakers.surroundRight.position.set(room.width / 2 - 0.8, room.height * 0.7, room.depth * 0.45);
    this.lastDistance = -1;
  }

  /**
   * Conecta um elemento HTMLVideoElement no pipeline 5.1
   */
  public attachVideo(video: HTMLMediaElement) {
    this.currentVideo = video;
    if (!this.ctx || !this.splitter) return;

    // Desmuta o elemento de vídeo nativo para alimentar a Web Audio API
    video.muted = false;

    let source = this.connectedVideos.get(video);
    if (!source) {
      try {
        source = this.ctx.createMediaElementSource(video);
        this.connectedVideos.set(video, source);
        source.connect(this.splitter);
      } catch (err) {
        console.warn('[AudioManager] Source already connected or error:', err);
      }
    }

    this.updateGain();
    this.resume();
  }

  public detachVideo(video: HTMLMediaElement) {
    if (this.currentVideo === video) {
      this.currentVideo = null;
    }
  }

  public setMuted(muted: boolean) {
    this.isMuted = muted;
    this.updateGain();
    if (!muted) {
      this.resume();
    }
  }

  public setVolume(vol: number) {
    this.volume = Math.max(0, Math.min(1, vol));
    this.updateGain();
  }

  private updateGain() {
    if (!this.masterGain || !this.ctx) return;
    const target = this.isMuted ? 0 : this.volume;
    this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.03);
  }

  public resume() {
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  public isReady(): boolean {
    return this.initialized;
  }
}

export const audioManager = new Spatial51AudioManager();
