import { useEffect, useRef, useState } from 'react';
import { Square, Volume2 } from 'lucide-react';

/** Never fall back to a cloud voice for scene descriptions or code. */
export function localVoice(voices: readonly SpeechSynthesisVoice[], text: string) {
  const language = /[\u3400-\u9fff]/.test(text) ? 'zh' : 'en';
  return voices.find(v => v.localService === true && v.lang.toLowerCase().split(/[-_]/)[0] === language);
}

export function spokenText(markdown: string): string {
  return markdown
    .replace(/^(?:\x60{3}|~{3})[^\n]*\n[\s\S]*?^(?:\x60{3}|~{3})\s*$/gm, ' 代码块。 ')
    .replace(/!?\[([^\]]{1,400})\]\([^)\r\n]{1,2048}\)/g, '$1')
    .replace(/(^|\n)[>#\s]+/g,'$1')
    .replace(/[*_\x60]/g, '')
    .trim().slice(0,8192);
}

/** A reply is silent until a deliberate user gesture. No page-level listeners. */
export function ReadReply({text}: {text:string}) {
  const utterance = useRef<SpeechSynthesisUtterance | undefined>(undefined);
  const [state,setState] = useState<'idle'|'active'|'unavailable'|'busy'>('idle');
  const speech = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
  useEffect(()=>{
    setState('idle');
    return () => {
      const active=utterance.current;
      if (active && speech) {
        active.onend=active.onerror=null;
        utterance.current=undefined;
        speech.cancel();
      }
    };
  },[speech,text]);
  if (!speech || typeof SpeechSynthesisUtterance === 'undefined') return null;
  const label = state==='active'?'停止朗读':'朗读回复';
  return <button type="button" className="dc-copy dc-speak" aria-label={label} title={label}
    aria-pressed={state==='active'} onClick={event=>{
      if (!event.isTrusted) return;
      const active = utterance.current;
      if (active) {
        active.onend=active.onerror=null;
        utterance.current=undefined;
        speech.cancel();
        setState('idle');
        return;
      }
      if (speech.speaking || speech.pending) { setState('busy'); return; }
      const prose = spokenText(text);
      const voice=localVoice(speech.getVoices(),prose);
      if (!voice || !prose) { setState('unavailable'); return; }
      const next=new SpeechSynthesisUtterance(prose);
      next.voice=voice;
      next.lang=voice.lang;
      utterance.current=next;
      const finish = (status:'idle'|'unavailable')=>{
        if (utterance.current!==next) return;
        utterance.current=undefined;
        setState(status);
      };
      next.onend=()=>finish('idle');
      next.onerror=()=>finish('unavailable');
      setState('active');
      try { speech.speak(next); } catch { finish('unavailable'); }
    }}>
    {state==='active'?<Square size={15} aria-hidden/>:<Volume2 size={15} aria-hidden/>}
    <span aria-live="polite">{state==='unavailable'?'本地语音不可用':state==='busy'?'请先停止当前朗读':label}</span>
  </button>;
}
