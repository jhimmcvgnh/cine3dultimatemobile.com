import { useEffect } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { useTheater } from '../store';
import { audioManager } from '../audio/audioManager';

/**
 * Componente R3F responsável por acoplar o sistema de som espacial 5.1
 * aos olhos/ouvidos virtuais do usuário (câmera) e posicionar as caixas de som no cinema.
 */
export function SpatialAudio() {
  const camera = useThree((s) => s.camera);
  const scene = useThree((s) => s.scene);
  const theater = useTheater((s) => s.theater);
  const muted = useTheater((s) => s.movieMuted);
  const volume = useTheater((s) => s.movieVolume);
  const playing = useTheater((s) => s.moviePlaying);

  useEffect(() => {
    audioManager.init(camera, scene, theater);
    audioManager.updateSeatAcoustics(camera, theater);
  }, [camera, scene, theater]);

  // Atualiza volume por distância, eco de sala e direção 3D sempre que a câmera/assento se mover
  useFrame(() => {
    audioManager.updateSeatAcoustics(camera, theater);
  });

  useEffect(() => {
    audioManager.setMuted(muted);
  }, [muted]);

  useEffect(() => {
    audioManager.setVolume(volume);
  }, [volume]);

  useEffect(() => {
    if (playing) {
      audioManager.resume();
    }
  }, [playing]);

  // Desbloqueia AudioContext em interações touch/click e ao voltar para o app no Android
  useEffect(() => {
    const handleGesture = () => {
      audioManager.resume();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        audioManager.resume();
      }
    };
    window.addEventListener('pointerdown', handleGesture, { passive: true });
    window.addEventListener('touchstart', handleGesture, { passive: true });
    window.addEventListener('keydown', handleGesture);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('pointerdown', handleGesture);
      window.removeEventListener('touchstart', handleGesture);
      window.removeEventListener('keydown', handleGesture);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  return null;
}
