import { memo, useId, useState } from 'react';
import Markdown from './Markdown.jsx';
import { Bot, Brain, Check, ChevronRight, ClipboardList, Copy, Info, Terminal, User } from 'lucide-react';
import { parseDate } from '../dates.js';
import ToolActivity from './ToolActivity.jsx';
import { MessageBookmarkButton } from './MessageBookmarks.jsx';
import { toolStatus } from '../tool-presentation.js';

function DeferredDetails({ summary, children, ...props }) {
  const [open, setOpen] = useState(false);
  return <details {...props} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{summary}</summary>
    {open && children()}
  </details>;
}

const timeOf = entry => parseDate(entry?.occurred_at)?.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) ?? '';
const lineCount = text => String(text ?? '').split('\n').length;

function CopyButton({ text, label }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1400); } catch { /* clipboard unavailable */ }
  };
  return <button type="button" className="copy-entry" onClick={copy} title={label} aria-label={label}>{copied ? <Check size={13}/> : <Copy size={13}/>}</button>;
}

/** Injected context (system reminders, environment, metadata), collapsed. */
function ContextChips({ context }) {
  return <div className="context-row">{context.map((c, i) => <DeferredDetails className="context-chip" key={`${c.tag}-${i}`}
    summary={<><Info size={12}/>{c.label}</>}>
    {() => <pre>{c.body}</pre>}
  </DeferredDetails>)}</div>;
}

function Prompt({ prompt, onBookmark }) {
  const copyText = [prompt.command, prompt.text, ...prompt.pasted].filter(Boolean).join('\n\n');
  return <article className="prompt-card" aria-label="Your message" data-reading-entry={prompt.entry.id}>
    <header className="turn-head">
      <span className="turn-avatar"><User size={13}/></span>
      <strong>You</strong>
      <span className="message-time">{timeOf(prompt.entry)}</span>
      <div className="message-copy-actions">
        <CopyButton text={copyText} label="Copy prompt"/>
        <MessageBookmarkButton onClick={onBookmark && (() => onBookmark(prompt.entry))}/>
      </div>
    </header>
    {prompt.command && <code className="command-chip">{prompt.command}</code>}
    {prompt.text && <div className="markdown-body prompt-text"><Markdown text={prompt.text} preserveLines/></div>}
    {prompt.pasted.map((paste, i) => <DeferredDetails className="pasted" key={i}
      summary={<><ClipboardList size={13}/>Pasted text · {lineCount(paste)} line{lineCount(paste) === 1 ? '' : 's'}</>}>
      {() => <pre>{paste}</pre>}
    </DeferredDetails>)}
    {prompt.context.length > 0 && <ContextChips context={prompt.context}/>}
  </article>;
}

function ToolCalls({ calls }) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const remaining = calls.filter(call => !toolStatus(call).completed);
  const completed = calls.length - remaining.length;
  return <section className="tool-list" aria-label="Tool activity">
    {completed > 0 && <button type="button" className="tool-list-toggle" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(open => !open)}>
      <ChevronRight className="tool-chevron" size={14}/><Terminal size={13}/>
      {completed} completed tool call{completed === 1 ? '' : 's'}
    </button>}
    <div id={id} className="tool-list-calls">
      {(expanded ? calls : remaining).map(call => <ToolActivity tool={call} key={call.key}/>)}
    </div>
  </section>;
}

function ReplyItem({ item, onBookmark }) {
  if (item.type === 'text') return <div className={onBookmark ? 'reply-text has-message-bookmark' : 'reply-text'} data-reading-entry={item.entry.id}>
    <div className="markdown-body"><Markdown text={item.text} preserveLines/></div>
    {onBookmark ? <div className="message-copy-actions">
      <CopyButton text={item.text} label="Copy reply"/>
      <MessageBookmarkButton onClick={() => onBookmark(item.entry)}/>
    </div> : <CopyButton text={item.text} label="Copy reply"/>}
  </div>;
  if (item.type === 'thinking') return <DeferredDetails className="thinking" summary={<><Brain size={13}/>Thinking</>}>
    {() => <div className="markdown-body"><Markdown text={item.text} preserveLines/></div>}
  </DeferredDetails>;
  if (item.type === 'tools') return <ToolCalls calls={item.calls}/>;
  if (item.type === 'context') return <ContextChips context={item.context}/>;
  return null;
}

/** The dialogue as turns: your prompt, then the agent's reply and actions. */
export const Conversation = memo(function Conversation({ turns, agentName, agentColor, onBookmark }) {
  return turns.map(turn => <section className="turn" id={`turn-${turn.id}`} key={turn.id}>
    {turn.prompt ? <Prompt prompt={turn.prompt} onBookmark={onBookmark}/> : <p className="turn-continued">Continued from earlier in the session</p>}
    {turn.items.length > 0 && <article className="reply" aria-label={`${agentName} response`}>
      <header className="turn-head reply-head">
        <span className={`turn-avatar agent-avatar ${agentColor}`}><Bot size={13}/></span>
        <strong>{agentName}</strong>
        <span className="speaker-label">Agent</span>
      </header>
      {turn.items.map(item => <ReplyItem item={item} key={item.key} onBookmark={onBookmark}/>)}
    </article>}
  </section>);
});

/** Every prompt on the page, to skim a session and jump to a turn. */
export function PromptIndex({ turns, onOpen }) {
  const prompts = turns.filter(t => t.prompt);
  if (!prompts.length) return null;
  return <ol className="prompt-index">{prompts.map((turn, i) => {
    const calls = turn.items.reduce((n, item) => n + (item.type === 'tools' ? item.calls.length : 0), 0);
    const replies = turn.items.filter(item => item.type === 'text').length;
    return <li key={turn.id} data-reading-entry={turn.prompt.entry.id}><button type="button" onClick={() => onOpen(turn.id)}>
      <span className="turn-number">{i + 1}</span>
      <span className="prompt-index-text">{turn.prompt.command && <code>{turn.prompt.command}</code>} {turn.prompt.text || (turn.prompt.pasted.length ? 'Pasted text' : '')}</span>
      <span className="prompt-index-meta">{timeOf(turn.prompt.entry)} · {replies} repl{replies === 1 ? 'y' : 'ies'}{calls ? ` · ${calls} tool call${calls === 1 ? '' : 's'}` : ''}</span>
    </button></li>;
  })}</ol>;
}
