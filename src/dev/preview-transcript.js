// Only synthetic browser fixtures reach this preview writer. The native writer
// owns redaction, limits, and atomic publication for personal histories.
export function downloadSampleHtml(detail, filename, includeTools) {
  const document = window.document.implementation.createHTMLDocument('Session transcript');
  document.documentElement.lang = 'en';
  const add = (parent, tag, body) => {
    const element = document.createElement(tag);
    if (body != null) element.textContent = body;
    parent.append(element);
    return element;
  };
  const charset = document.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  document.head.prepend(charset);
  const csp = add(document.head, 'meta');
  csp.httpEquiv = 'Content-Security-Policy';
  csp.content = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
  add(document.head, 'style', 'body { color-scheme: light dark; max-width: 52rem; margin: 2rem auto; padding: 1rem; font: 16px/1.6 system-ui, sans-serif; } article { margin: 1rem 0; padding: 1rem; border: 1px solid GrayText; border-radius: .6rem; } .message, pre { white-space: pre-wrap; overflow-wrap: anywhere; }');
  const main = add(document.body, 'main');
  add(main, 'p', 'Hession preview transcript');
  add(main, 'h1', detail.session.title || 'Untitled session');
  const toolCard = (parent, name, bodies) => {
    const card = add(parent, 'details');
    add(card, 'summary', name || 'Recorded tool details');
    for (const body of bodies) if (body) add(card, 'pre', body);
  };
  for (const entry of detail.entries) {
    const conversation = ['user', 'assistant'].includes(entry.role) && ['user', 'assistant', 'message'].includes(entry.kind);
    const recordedTool = entry.role === 'tool' || ['tool_call', 'tool_result', 'tool', 'tool_use', 'command_execution'].includes(entry.kind);
    if (!conversation && !(includeTools && recordedTool)) continue;
    const tools = includeTools ? entry.tools || [] : [];
    const parts = (entry.parts || []).filter(part => (part.kind === 'text' && part.text)
      || (includeTools && !tools.length && ['tool_call', 'tool_result', 'tool_use', 'tool_output'].includes(part.kind) && (part.text || part.data_json)));
    if (!parts.length && !tools.length) continue;
    const item = add(main, 'article');
    add(item, 'h2', conversation ? entry.role === 'user' ? 'User' : 'Agent' : 'Tool activity');
    for (const part of parts) {
      if (conversation && part.kind === 'text') add(item, 'div', part.text).className = 'message';
      else toolCard(item, '', [part.text, part.data_json]);
    }
    for (const tool of tools) {
      toolCard(item, tool.tool_name, [tool.command_text, tool.arguments_json, tool.result_text]);
    }
  }
  const url = URL.createObjectURL(new Blob(['<!doctype html>\n', document.documentElement.outerHTML], { type: 'text/html;charset=utf-8' }));
  const link = window.document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  // Give the browser time to consume the object URL, including WebKit.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
