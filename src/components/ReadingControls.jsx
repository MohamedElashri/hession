import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Ellipsis, Maximize2, Minimize2, PanelLeft, Search, SlidersHorizontal } from 'lucide-react';
import { READING_DEFAULTS, WIDTH_LIMITS } from '../reading-layout.js';

export function PanelResize({ layout, setting, label, className = '' }) {
  const settings = useSyncExternalStore(layout.subscribe, layout.getSnapshot);
  const drag = useRef(null);
  const [min, max] = WIDTH_LIMITS[setting];
  const finish = event => {
    if (!drag.current || (event && event.pointerId !== drag.current.id)) return;
    drag.current = null; layout.save();
    if (event?.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  useEffect(() => () => { if (drag.current) layout.save(); }, [layout]);
  return <div className={`panel-resize ${className}`} role="separator" tabIndex={0} aria-label={label}
    aria-orientation="vertical" aria-valuemin={min} aria-valuemax={max} aria-valuenow={settings[setting]} aria-valuetext={`${settings[setting]} pixels`}
    title={`${label}. Drag or use arrow keys; double-click to reset.`}
    onDoubleClick={() => layout.update({ [setting]: READING_DEFAULTS[setting] })}
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.preventDefault(); event.currentTarget.focus();
      drag.current = { id: event.pointerId, x: event.clientX, width: event.currentTarget.previousElementSibling.getBoundingClientRect().width };
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }}
    onPointerMove={event => { const start = drag.current; if (start && start.id === event.pointerId) layout.update({ [setting]: start.width + event.clientX - start.x }, { persist: false }); }}
    onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={() => { if (drag.current) { drag.current = null; layout.save(); } }}
    onKeyDown={event => {
      const change = { ArrowLeft: -10, ArrowRight: 10 }[event.key];
      if (change != null || ['Home', 'End'].includes(event.key)) {
        event.preventDefault(); event.stopPropagation();
        const preferredWidth = settings[setting];
        const visibleWidth = event.currentTarget.previousElementSibling.getBoundingClientRect().width;
        const startingWidth = change < 0 && visibleWidth ? visibleWidth : preferredWidth;
        layout.update({ [setting]: event.key === 'Home' ? min : event.key === 'End' ? max : startingWidth + change * (event.shiftKey ? 5 : 1) });
      }
    }}/>;
}

export default function ReadingControls({ layout, onSearch, onBrowse, primaryActions, actions }) {
  const settings = useSyncExternalStore(layout.subscribe, layout.getSnapshot);
  const menu = useRef(null);
  const more = useRef(null);
  useEffect(() => {
    const outside = event => { if (menu.current?.open && !menu.current.contains(event.target)) menu.current.open = false; };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, []);
  const closeMore = () => {
    menu.current.open = false;
    more.current.focus();
  };
  const toggle = key => layout.update({ [key]: !settings[key] });
  const focusLabel = settings.focusMode ? 'Exit focus' : 'Focus mode';
  return <div className="reader-actions" role="group" aria-label="Reading controls">
    <BrowseSessions onBrowse={onBrowse}/>
    {onSearch && <button type="button" className="icon-button reader-search-button" aria-label="Search conversation" title="Search this session"
      aria-expanded={settings.searchVisible} aria-controls={settings.searchVisible ? 'session-search-panel' : undefined} onClick={onSearch}><Search size={16}/></button>}
    <button type="button" className="icon-button reader-focus-button" aria-label={focusLabel} aria-pressed={settings.focusMode}
      title={focusLabel} onClick={() => layout.update({ focusMode: !settings.focusMode, searchVisible: false })}>
      {settings.focusMode ? <Minimize2 size={16}/> : <Maximize2 size={16}/>}
    </button>
    <details className="reader-more" ref={menu} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
    }} onKeyDown={event => {
      if (menu.current.open && event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault(); event.stopPropagation(); closeMore();
      }
    }}>
      <summary className="icon-button" ref={more} aria-label="More session actions" title="More session actions"><Ellipsis size={18}/></summary>
      <div className="reader-more-panel">
        <div className="reader-more-actions">
          {actions.map(({ label, Icon, run, title }) =>
            <button type="button" className="reader-menu-item" key={label} title={title} onClick={() => { closeMore(); run(); }}><Icon size={15}/>{label}</button>)}
        </div>
        <details className="reader-layout-menu">
          <summary className="reader-menu-item"><SlidersHorizontal size={15}/>Reading layout</summary>
          <div className="reading-layout-options">
            {Object.entries({ navHidden: 'Hide navigation', listHidden: 'Hide session list', filtersHidden: 'Hide search and filters', headerHidden: 'Hide session details', toolsHidden: 'Hide view controls' }).map(([key, label]) =>
              <label className="reader-check" key={key}><input type="checkbox" checked={settings[key]} onChange={() => toggle(key)}/>{label}</label>)}
            <label className="reader-check"><input type="checkbox" checked={settings.fullWidth} onChange={() => toggle('fullWidth')}/>Use available reading width</label>
            {Object.entries({ navWidth: 'Navigation width', listWidth: 'Session list width', readingWidth: 'Reading width' }).map(([key, label]) =>
              <label className="reader-width" key={key}><span>{label}<output>{settings[key]} px</output></span>
                <input type="range" aria-label={label} min={WIDTH_LIMITS[key][0]} max={WIDTH_LIMITS[key][1]} step="10" value={settings[key]} disabled={key === 'readingWidth' && settings.fullWidth}
                  onChange={event => layout.update({ [key]: Number(event.target.value) }, { persist: false })}
                  onPointerUp={() => layout.save()} onKeyUp={() => layout.save()} onBlur={() => layout.save()}/></label>)}
            <button type="button" className="btn" onClick={() => layout.reset()}>Reset layout</button>
            {layout.getSaveError() && <p role="status">{layout.getSaveError()}</p>}
          </div>
        </details>
      </div>
    </details>
    <div className="reader-primary-actions">{primaryActions}</div>
  </div>;
}

export function BrowseSessions({ onBrowse }) {
  return <button type="button" className="icon-button reader-mobile-back" aria-label="Browse sessions" title="Browse sessions" onClick={onBrowse}><PanelLeft size={16}/></button>;
}
