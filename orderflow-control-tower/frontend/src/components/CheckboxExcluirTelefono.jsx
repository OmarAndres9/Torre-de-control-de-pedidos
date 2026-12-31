import React, { useState, useEffect, useMemo } from 'react';
import { ShieldCheck } from 'lucide-react';
import { subscribeSSE } from '../utils/sseBus';

function tail9(tel) {
  const d = String(tel || '').replace(/\D/g, '');
  return d.length >= 8 ? (d.length >= 9 ? d.slice(-9) : d) : '';
}

/**
 * Chulito persistente ligado al NÚMERO DE TELÉFONO (no al pedido).
 * Al marcarlo, cualquier pedido actual, nuevo o actualizado con ese número
 * queda excluido de envíos masivos y automáticos de WhatsApp.
 */
export default function CheckboxExcluirTelefono({
  phone = '',
  nombre = '',
  token = '',
  className = '',
}) {
  const [excludedItems, setExcludedItems] = useState([]);
  const [saving, setSaving] = useState(false);

  const phoneTail = useMemo(() => tail9(phone), [phone]);
  const isExcluded = useMemo(() => {
    if (!phoneTail) return false;
    return excludedItems.some((it) => tail9(it?.phone || it) === phoneTail);
  }, [excludedItems, phoneTail]);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    fetch('/api/whatsapp/excluded-phones', {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!cancelled && Array.isArray(json?.items)) {
          setExcludedItems(json.items);
        }
      })
      .catch(() => {});

    const unsub = subscribeSSE('excluded_phones_updated', (e) => {
      try {
        const data = JSON.parse(e.data);
        if (Array.isArray(data?.items)) {
          setExcludedItems(data.items);
        }
      } catch (_) {}
    });
    return () => {
      cancelled = true;
      if (typeof unsub === 'function') unsub();
    };
  }, [token]);

  if (!phoneTail) return null;

  const handleToggle = async (e) => {
    const nextExcluded = e.target.checked;
    if (!token || saving) return;
    setSaving(true);
    setExcludedItems((prev) => {
      const rest = prev.filter((it) => tail9(it?.phone || it) !== phoneTail);
      if (!nextExcluded) return rest;
      return [{ phone: String(phone).replace(/\D/g, ''), nombre: String(nombre || '').trim() }, ...rest];
    });
    try {
      const res = await fetch('/api/whatsapp/excluded-phones/toggle', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          phone: String(phone),
          excluded: nextExcluded,
          nombre: String(nombre || '').trim(),
          motivo: 'Conductor de confianza (no enviar masivo)',
        }),
      });
      if (res.ok) {
        const json = await res.json();
        if (Array.isArray(json?.items)) {
          setExcludedItems(json.items);
        }
      }
    } catch (_) {
    } finally {
      setSaving(false);
    }
  };

  return (
    <label
      className={`mt-1.5 flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold cursor-pointer select-none transition-colors ${
        isExcluded
          ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200'
          : 'bg-white/80 dark:bg-slate-900/70 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-emerald-400'
      } ${className}`}
      title="Aplica al NÚMERO de teléfono en TODOS los pedidos actuales y futuros"
    >
      <input
        type="checkbox"
        checked={isExcluded}
        disabled={saving}
        onChange={handleToggle}
        className="w-3.5 h-3.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
      />
      <ShieldCheck className={`w-3.5 h-3.5 shrink-0 ${isExcluded ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}`} />
      <span>
        {isExcluded
          ? 'Número excluido de envíos masivos/automáticos (conductor de confianza)'
          : 'Excluir este número de envíos masivos (conductor juicioso)'}
      </span>
    </label>
  );
}
