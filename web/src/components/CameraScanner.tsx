import { useEffect, useRef, useState } from 'react';
import { Modal } from './ui';

// Phone camera as a barcode scanner, using the browser's built-in BarcodeDetector
// (Chrome and Edge on Android, Windows and Mac). Where it's missing the button is hidden.

declare global {
  interface Window {
    BarcodeDetector?: {
      new (opts?: { formats: string[] }): { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };
      getSupportedFormats?: () => Promise<string[]>;
    };
  }
}

export const cameraScanSupported = () => typeof window !== 'undefined' && !!window.BarcodeDetector && !!navigator.mediaDevices?.getUserMedia;

const WANTED = ['code_128', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_39', 'qr_code'];

export function CameraScanner({ onCode, onClose }: { onCode: (code: string) => void | Promise<void>; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<string | null>(null);
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    let timer: number | undefined;
    const recent = new Map<string, number>();

    (async () => {
      try {
        const supported = (await window.BarcodeDetector!.getSupportedFormats?.()) ?? WANTED;
        const detector = new window.BarcodeDetector!({ formats: WANTED.filter((f) => supported.includes(f)) });
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        if (stopped) return;
        const v = video.current!;
        v.srcObject = stream;
        await v.play();
        const tick = async () => {
          if (stopped) return;
          try {
            if (v.readyState >= 2) {
              const found = await detector.detect(v);
              const code = found[0]?.rawValue?.trim();
              const now = Date.now();
              // Same item held in front of the camera only counts once every 2 seconds.
              if (code && now - (recent.get(code) ?? 0) > 2000) {
                recent.set(code, now);
                setLast(code);
                navigator.vibrate?.(60);
                await onCodeRef.current(code);
              }
            }
          } catch {
            /* a bad frame is fine; try the next one */
          }
          timer = window.setTimeout(tick, 150);
        };
        void tick();
      } catch (e) {
        const name = (e as Error).name;
        setError(name === 'NotAllowedError' ? 'Camera permission was refused. Allow the camera in the browser settings to scan.' : 'Could not open the camera on this device.');
      }
    })();

    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <Modal title="Scan with camera" onClose={onClose}>
      {error ? (
        <div className="alert alert-error">{error}</div>
      ) : (
        <div className="camera-box">
          <video ref={video} playsInline muted />
          <div className="camera-frame" aria-hidden />
        </div>
      )}
      <p className="muted center" role="status">
        {last ? `Added ${last}. Scan the next item.` : 'Point the camera at the barcode. Items are added as they are scanned.'}
      </p>
      <div className="modal-actions">
        <button className="btn btn-primary" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}
