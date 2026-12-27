// Captcha Cap (auto-hébergé) avant un envoi. Une fois réussi, l'API remet un
// laissez-passer signé de 7 jours, gardé ici : pas de nouveau captcha d'ici là.
import axios from 'axios';

// URL publique de la clé Cap (https://cap…/<clé>/), vide = captcha désactivé.
export const CAP_ENDPOINT: string = import.meta.env.VITE_CAP_ENDPOINT || '';
const STORAGE_KEY = 'st-pass';

// Stockage indisponible (navigation privée, cookies bloqués) : pas de
// laissez-passer, le captcha est simplement redemandé.
export function loadPass(): string | undefined {
  try {
    const pass = localStorage.getItem(STORAGE_KEY);
    // <id>.<expiration en ms>.<signature>
    if (pass && Number(pass.split('.')[1]) > Date.now()) return pass;
    localStorage.removeItem(STORAGE_KEY);
  } catch { /* voir ci-dessus */ }
  return undefined;
}

export function savePass(pass: string) {
  try { localStorage.setItem(STORAGE_KEY, pass); } catch { /* voir ci-dessus */ }
}

export function clearPass() {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* voir ci-dessus */ }
}

// Message à afficher si l'API a refusé l'envoi à cause du captcha.
export function captchaErrorMessage(err: unknown, endpoint = CAP_ENDPOINT): string | undefined {
  const code = axios.isAxiosError(err) ? err.response?.data?.code : undefined;
  if (code === 'captcha_unavailable') return "La vérification anti-robot est indisponible. Réessayez dans quelques minutes.";
  if (code !== 'captcha_required') return undefined;
  clearPass();   // refusé par l'API : le captcha doit réapparaître
  return endpoint
    ? "Refaites la vérification anti-robot, puis renvoyez."
    : "Le site a été mis à jour. Rechargez la page, puis réessayez.";
}

let script: Promise<void> | undefined;

// Chargé seulement quand le captcha doit s'afficher.
export function loadCapWidget(): Promise<void> {
  return script ??= new Promise<void>((resolve, reject) => {
    const { origin } = new URL(CAP_ENDPOINT);
    Object.assign(window, {
      CAP_CUSTOM_WASM_URL: `${origin}/assets/cap_wasm_bg.wasm`,
      CAP_CUSTOM_HASHWX_URL: `${origin}/assets/hashwx.wasm`,
      CAP_SCRIPT_NONCE: document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')?.nonce,
      // Le script de contrôle n'a accès ni à la page ni à la clé du lien.
      CAP_ISOLATE: true,
    });
    const el = document.createElement('script');
    el.src = `${origin}/assets/widget.js`;
    el.onload = () => customElements.get('cap-widget') ? resolve() : reject(new Error('cap-widget absent'));
    el.onerror = () => { el.remove(); reject(new Error('widget Cap injoignable')); };
    document.head.append(el);
  }).catch(err => { script = undefined; throw err; });
}
