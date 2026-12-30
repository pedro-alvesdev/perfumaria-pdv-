const HTML5_QRCODE_CDN = 'https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.8/html5-qrcode.min.js';

let html5QrcodeLoader = null;

function loadHtml5Qrcode() {
  if (window.Html5Qrcode) {
    return Promise.resolve(window.Html5Qrcode);
  }
  if (!html5QrcodeLoader) {
    html5QrcodeLoader = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = HTML5_QRCODE_CDN;
      script.async = true;
      script.onload = () => {
        if (window.Html5Qrcode) {
          resolve(window.Html5Qrcode);
        } else {
          reject(new Error('Biblioteca de scanner indisponível.'));
        }
      };
      script.onerror = () => reject(new Error('Falha ao carregar leitor de código de barras.'));
      document.head.appendChild(script);
    });
  }
  return html5QrcodeLoader;
}

function playFeedback() {
  // Vibração no celular
  if (navigator.vibrate) {
    navigator.vibrate(90);
  }
  // Bip curto via Web Audio API (sem arquivos externos)
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 1100;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    setTimeout(() => {
      osc.stop();
      ctx.close().catch(() => {});
    }, 110);
  } catch (_err) {
    // Ignora se áudio for bloqueado
  }
}

/**
 * Leitor de código de barras com html5-qrcode e solicitação explícita de permissão da câmera.
 */
export class BarcodeScanner {
  constructor({ containerId, onDetected, onStatus }) {
    this.containerId = containerId;
    this.onDetected = onDetected;
    this.onStatus = onStatus;
    this.scanner = null;
    this.running = false;
    this.handlingDetection = false;
  }

  async start() {
    if (!window.isSecureContext && location.hostname !== 'localhost') {
      this.onStatus('A câmera exige HTTPS (ex.: Vercel). Use a digitação manual abaixo.');
      return false;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.onStatus('Este navegador não suporta câmera. Digite o código manualmente abaixo.');
      return false;
    }

    try {
      this.onStatus('Solicitando permissão da câmera traseira...');
      // Solicitação explícita de permissão antes de iniciar o leitor
      const testStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false
      });
      testStream.getTracks().forEach((t) => t.stop());

      this.onStatus('Carregando leitor de código de barras...');
      const Html5Qrcode = await loadHtml5Qrcode();

      this.scanner = new Html5Qrcode(this.containerId, { verbose: false });
      this.handlingDetection = false;

      const formats = window.Html5QrcodeSupportedFormats
        ? [
            window.Html5QrcodeSupportedFormats.EAN_13,
            window.Html5QrcodeSupportedFormats.EAN_8,
            window.Html5QrcodeSupportedFormats.UPC_A,
            window.Html5QrcodeSupportedFormats.UPC_E,
            window.Html5QrcodeSupportedFormats.CODE_128
          ]
        : undefined;

      await this.scanner.start(
        { facingMode: 'environment' },
        {
          fps: 10,
          qrbox: { width: 250, height: 130 },
          aspectRatio: 1.333,
          formatsToSupport: formats
        },
        async (decodedText) => {
          if (this.handlingDetection || !decodedText) return;
          this.handlingDetection = true;
          playFeedback();
          await this.stop();
          this.onDetected(decodedText.trim());
        },
        () => {
          // Ignora frames sem código detectado
        }
      );

      this.running = true;
      this.onStatus('Aponte a câmera para o código de barras.');
      return true;
    } catch (err) {
      const name = err && err.name ? err.name : '';
      let msg = 'Não foi possível abrir a câmera. Digite o código manualmente abaixo.';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        msg = 'Permissão da câmera negada. Libere nas configurações ou digite o código abaixo.';
      } else if (name === 'NotFoundError') {
        msg = 'Nenhuma câmera encontrada neste aparelho. Digite o código abaixo.';
      } else if (err && err.message) {
        msg = err.message;
      }
      this.onStatus(msg);
      await this.stop();
      return false;
    }
  }

  async stop() {
    if (this.scanner) {
      try {
        if (this.running) {
          await this.scanner.stop();
        }
        this.scanner.clear();
      } catch (_err) {
        // Ignora erro ao encerrar
      }
      this.scanner = null;
    }
    this.running = false;
  }
}
