import { useId, useLayoutEffect, useRef } from 'react';
import { X } from 'lucide-react';
import useModalDialog from './useModalDialog.js';
import { trapDialogFocus } from './dialog-focus.js';
import '../styles/session-navigation.css';

export default function SessionNavigationDialog({ title, children, onClose }) {
  const dialog = useModalDialog();
  const titleId = useId();
  const closeButton = useRef(null);
  useLayoutEffect(() => closeButton.current?.focus(), []);

  return <dialog ref={dialog} className="data-dialog session-navigation-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => {
      if (event.target !== event.currentTarget) return;
      const { top, right, bottom, left } = event.currentTarget.getBoundingClientRect();
      if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) onClose();
    }}
    onKeyDown={event => {
      if (event.nativeEvent?.isComposing || event.keyCode === 229) return;
      if (trapDialogFocus(event, dialog.current)) return;
      if (event.key === 'Escape' && !event.repeat && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    }}>
    <div className="session-navigation-heading">
      <h2 id={titleId}>{title}</h2>
      <button ref={closeButton} type="button" className="icon-button" aria-label={`Close ${title}`} onClick={onClose}><X size={18}/></button>
    </div>
    {children}
  </dialog>;
}
