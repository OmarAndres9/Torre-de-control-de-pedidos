// ==============================================================================
// UTILIDAD UNIVERSAL DE PORTAPAPELES (HTTP & HTTPS)
// Compatible con entornos locales, LAN por IP (http://192.168.x.x) y producción HTTPS
// ==============================================================================

/**
 * Copia texto al portapapeles de manera 100% fiable en cualquier navegador,
 * incluso cuando la aplicación se ejecuta sobre HTTP (IP local) donde
 * navigator.clipboard está bloqueado o indefinido por restricciones del navegador.
 * 
 * @param {string} text - Texto que se desea copiar al portapapeles
 * @returns {Promise<boolean>} - true si se copió con éxito, false si falló
 */
export const copyToClipboard = async (text) => {
  if (typeof text !== 'string') {
    text = String(text ?? '');
  }
  if (!text) return false;

  // 1. Intentar API moderna navigator.clipboard si el contexto es seguro (HTTPS o localhost)
  if (typeof window !== 'undefined' && window.isSecureContext && navigator?.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (err) {
      console.warn('[Clipboard] Falló navigator.clipboard.writeText, recurriendo a fallback:', err);
    }
  }

  // 2. Fallback universal usando elemento textarea temporal + document.execCommand('copy')
  // Este método funciona de forma garantizada en conexiones HTTP sobre red local (LAN)
  try {
    const textArea = document.createElement('textarea');
    textArea.value = text;
    textArea.setAttribute('readonly', '');
    
    // Posicionamiento invisible fuera de vista sin provocar saltos de pantalla
    textArea.style.position = 'fixed';
    textArea.style.top = '0';
    textArea.style.left = '0';
    textArea.style.width = '2em';
    textArea.style.height = '2em';
    textArea.style.padding = '0';
    textArea.style.border = 'none';
    textArea.style.outline = 'none';
    textArea.style.boxShadow = 'none';
    textArea.style.background = 'transparent';
    textArea.style.opacity = '0';
    textArea.style.zIndex = '-9999';

    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();
    textArea.setSelectionRange(0, text.length);

    const successful = document.execCommand('copy');
    document.body.removeChild(textArea);
    return successful;
  } catch (fallbackErr) {
    console.error('[Clipboard] Fallback execCommand falló:', fallbackErr);
    return false;
  }
};
