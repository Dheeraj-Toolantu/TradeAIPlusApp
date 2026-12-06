import { useEffect, useRef, useState } from "react";

type Detector = { detect(source: HTMLVideoElement): Promise<Array<{ rawValue: string }>> };

/** Browser QR scanner (BarcodeDetector + the rear camera): returns the first code it reads. */
export function QrScanSheet({ onResult, onClose }: { onResult: (text: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    (async () => {
      try {
        const Ctor = (window as unknown as { BarcodeDetector: new (options: { formats: string[] }) => Detector }).BarcodeDetector;
        const detector = new Ctor({ formats: ["qr_code"] });
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
        if (stopped || !video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        const tick = async () => {
          if (stopped || !video.current) return;
          const codes = await detector.detect(video.current).catch(() => []);
          if (codes[0]?.rawValue) { onResult(codes[0].rawValue); return; }
          timer = setTimeout(() => void tick(), 250);
        };
        void tick();
      } catch (error) {
        setProblem(error instanceof Error && /Permission|NotAllowed/i.test(`${error.name} ${error.message}`) ? "Camera permission was refused." : "The camera could not be opened.");
      }
    })();
    return () => { stopped = true; if (timer) clearTimeout(timer); stream?.getTracks().forEach((track) => track.stop()); };
  }, [onResult]);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet qr-sheet" role="dialog" aria-modal="true" aria-label="Scan QR code" onClick={(event) => event.stopPropagation()}>
        <div className="grab" />
        <h3>Scan the token's QR code</h3>
        <div className="qr-frame"><video ref={video} playsInline muted /><span className="qr-target" /></div>
        <p>{problem || "Point the camera at the QR code. It is read automatically."}</p>
        <div className="actions"><button className="btn block" onClick={onClose}>Cancel</button></div>
      </div>
    </div>
  );
}
