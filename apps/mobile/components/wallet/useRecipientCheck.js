import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../ui.jsx';
import { lookupRecipient } from '../../state/ledger.js';

const CHECK_DELAY_MS = 450;

/**
 * Looks up whose account an ID / @handle / email is, as the person types, so they can see the owner's name before
 * they pay or save them (same behaviour as the website's send box). One shared implementation for Send and Recipients.
 *
 *   const r = useRecipientCheck();
 *   <Field value={r.text} onChangeText={r.change} onBlur={r.confirmNow} />  {r.check.message}
 *   const owner = await r.confirmNow();   // { full_name, kapita_id, handle } or null
 */
export function useRecipientCheck() {
  const [text, setText] = useState('');
  const [check, setCheck] = useState({ state: 'idle', message: '' }); // idle | busy | ok | bad
  const seq = useRef(0);
  const timer = useRef(null);
  const checked = useRef({ query: '', owner: null });
  const latestText = useRef('');

  useEffect(() => () => clearTimeout(timer.current), []);

  const run = useCallback(async (raw) => {
    clearTimeout(timer.current);
    const query = raw.trim();
    if (!query) {
      seq.current += 1;
      checked.current = { query: '', owner: null };
      setCheck({ state: 'idle', message: '' });
      return null;
    }
    if (checked.current.owner && checked.current.query === query) return checked.current.owner;
    const id = seq.current + 1;
    seq.current = id;
    setCheck({ state: 'busy', message: 'Checking account…' });
    try {
      const owner = await lookupRecipient(query);
      if (id !== seq.current) return null; // the box changed while we were asking
      checked.current = { query, owner };
      setCheck({ state: 'ok', message: `✓ ${owner.full_name} (${owner.kapita_id})` });
      return owner;
    } catch (err) {
      if (id !== seq.current) return null;
      setCheck({ state: 'bad', message: errorMessage(err, 'Could not check this account. Try again.') });
      return null;
    }
  }, []);

  const change = useCallback((value) => {
    setText(value);
    latestText.current = value;
    clearTimeout(timer.current);
    if (checked.current.query !== value.trim()) {
      seq.current += 1;
      checked.current = { query: '', owner: null };
      setCheck({ state: 'idle', message: '' });
    }
    if (value.trim().length >= 3) timer.current = setTimeout(() => run(value), CHECK_DELAY_MS);
  }, [run]);

  /** Set the box programmatically (scanned QR, saved recipient) and check it straight away. */
  const preset = useCallback((value) => {
    setText(value);
    latestText.current = value;
    return run(value);
  }, [run]);

  const confirmNow = useCallback(() => run(latestText.current), [run]);

  return { text, check, change, preset, confirmNow };
}
