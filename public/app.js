'use strict';

const element = id => document.getElementById(id);
const demo = location.protocol === 'file:' || document.querySelector('meta[name="relay-mode"]')?.content === 'demo';
const storageKey = 'relay.inbox.v1';
const pageSize = 5;
const ranks = ['Urgent', 'High', 'Normal', 'Low'];
const mailboxNames = {inbox:'Inbox', waiting:'Waiting', resolved:'Resolved', urgent:'Urgent', review:'Needs review', all:'All conversations'};
const statusNames = {'needs-review':'Needs review', escalated:'Escalated', waiting:'Waiting', approved:'Resolved'};
let tickets = [];
let mailbox = 'inbox';
let page = 1;
let selected = null;
let composing = false;
let toastTimer;
let requestKey;
let previousInput;
const busy = new Set();
const edits = new Map();

function notice(text) {
  const toast = element('toast');
  toast.textContent = text;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 5000);
}

function node(tag, text, className) {
  const item = document.createElement(tag);
  item.textContent = text;
  if (className) item.className = className;
  return item;
}

async function api(path, method = 'GET', value) {
  const response = await fetch(path, {
    method,
    headers: value ? {'Content-Type':'application/json'} : {},
    body: value && JSON.stringify(value)
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || 'Request failed.'), {status:response.status});
  return result;
}

function seedDemo() {
  return window.DEMO_TICKETS.map(t => {
    const minutes = parseInt(t.received) * (t.received.includes('hr') ? 60 : 1);
    return {...t, mode:'local-demo', version:1, createdAt:new Date(Date.now() - minutes * 60000).toISOString()};
  });
}

function readDemo() {
  const saved = localStorage.getItem(storageKey);
  return saved ? JSON.parse(saved) : seedDemo();
}

async function load() {
  tickets = demo ? readDemo() : await api('/api/tickets');
  if (!Array.isArray(tickets)) throw new Error('Could not read conversations.');
}

function matches(t, view) {
  switch (view) {
    case 'all': return true;
    case 'waiting': return t.status === 'waiting';
    case 'resolved': return t.status === 'approved';
    case 'urgent': return t.priority === 'Urgent' && t.status !== 'approved';
    case 'review': return t.status === 'needs-review';
    default: return ['needs-review','escalated'].includes(t.status);
  }
}

function compare(a,b) {
  const byDate = Date.parse(b.createdAt) - Date.parse(a.createdAt);
  switch (element('sort').value) {
    case 'priority': return ranks.indexOf(a.priority) - ranks.indexOf(b.priority) || byDate;
    case 'old': return -byDate;
    default: return byDate;
  }
}

function ticketButton(ticket) {
  const button = node('button','','ticket');
  button.classList.toggle('selected',ticket.id === selected);
  button.setAttribute('aria-pressed',String(ticket.id === selected));
  const heading = node('span','','ticket-top');
  heading.append(node('span',ticket.name,'customer-name'),node('time',new Date(ticket.createdAt).toLocaleString(),'ticket-time'));
  const tags = node('span','','ticket-tags');
  tags.append(node('span',ticket.category,'pill category'),node('span',ticket.priority,'pill priority-'+ticket.priority.toLowerCase()),node('span',statusNames[ticket.status],'pill'));
  button.append(heading,node('strong',ticket.subject,'ticket-subject'),node('span',ticket.message,'ticket-preview'),tags);
  button.onclick = () => { selected = ticket.id; render(); };
  return button;
}

function render() {
  const count = view => tickets.filter(t => matches(t,view)).length;
  for (const button of element('mailboxes').children) {
    const view = button.dataset.view;
    button.lastChild.textContent = count(view);
    button.classList.toggle('active',view === mailbox);
    button.setAttribute('aria-current',view === mailbox ? 'page' : 'false');
  }
  element('view-title').textContent = element('crumb').textContent = mailboxNames[mailbox];
  for (const view of ['review','waiting','resolved']) element(view+'-total').textContent = count(view);
  const query = element('search').value.trim().toLowerCase();
  const priority = element('priority').value;
  const filtered = tickets.filter(t => matches(t,mailbox) && (!priority || t.priority === priority) &&
    [t.subject,t.message,t.name,t.email,t.id,t.category].join(' ').toLowerCase().includes(query)).sort(compare);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  page = Math.max(1, Math.min(page, pages));
  const offset = (page-1)*pageSize;
  const visible = filtered.slice(offset,offset+pageSize);
  if (!visible.some(t => t.id === selected)) selected = null;
  const list = element('ticket-list');
  list.replaceChildren(...visible.map(ticketButton));
  if (!visible.length) list.append(node('p','No matching conversations.','empty-list'));
  element('range').textContent = filtered.length ? (offset+1)+'–'+(offset+visible.length)+' of '+filtered.length : '0 conversations';
  element('page').textContent = page+' / '+pages;
  element('previous').disabled = page === 1;
  element('next').disabled = page === pages;
  drawDetails();
}

function articles(ticket) {
  return (ticket.sources || []).map(source => {
    const id = typeof source === 'string' ? source : source.id;
    return window.DEMO_KNOWLEDGE.find(doc => doc.id === id) || (typeof source === 'object' ? source : null);
  }).filter(Boolean);
}

function info(title, text) {
  element('info-title').textContent = title;
  element('info-body').textContent = text;
  element('information').showModal();
}

function drawDetails() {
  const t = tickets.find(item => item.id === selected);
  element('detail-content').hidden = !t;
  element('detail-empty').hidden = !!t;
  element('detail-column').classList.toggle('open',!!t);
  if (!t) return;
  const locked = t.status === 'approved';
  const pending = busy.has(t.id);
  element('ticket-id').textContent = t.id;
  element('ticket-subject').textContent = t.subject;
  element('sender').textContent = [t.name,t.email].filter(Boolean).join(' · ');
  element('message').textContent = t.message;
  element('analysis-title').textContent = t.mode === 'local-demo' ? 'Demo analysis' : 'Triage';
  element('summary').textContent = t.summary || t.sentiment;
  element('tags').replaceChildren(...[t.category,t.priority+' priority',statusNames[t.status]].map(label => node('span',label,'pill')));
  const sources = articles(t);
  element('sources').replaceChildren(...sources.map(doc => {
    const link = node('button',doc.id+' · '+doc.title,'source-link');
    link.onclick = () => info(doc.title,doc.text || doc.id);
    return link;
  }));
  element('reply').value = edits.get(t.id)?.reply ?? t.reply;
  element('reply').readOnly = locked || pending;
  element('draft-state').textContent = pending ? 'Working…' : locked ? 'Approved' : edits.has(t.id) ? 'Unsaved changes' : 'Ready for review';
  for (const id of ['save','approve','regenerate','insert-source']) {
    element(id).hidden = locked;
    element(id).disabled = pending;
  }
  element('insert-source').disabled = pending || !sources.length;
  element('move').disabled = pending;
  element('move').textContent = locked ? 'Reopen' : t.status === 'waiting' ? 'Return to inbox' : 'Move to waiting';
}

function demoDraft(input) {
  const keywords = [['Account access',/password|sign.in|login/],['Shipping',/ship|tracking|parcel/],['Refund',/refund|return/],['Billing',/bill|charg|invoice|card/],['Subscription',/subscription|cancel|renew/]];
  const text = input.subject+' '+input.message;
  const index = keywords.findIndex(([,re]) => re.test(text.toLowerCase()));
  const doc = window.DEMO_KNOWLEDGE[index];
  return {category:keywords[index]?.[0] || 'General', priority:/urgent|asap|fraud/i.test(text) ? 'Urgent' : 'Normal',
    sentiment:'Neutral', confidence:0, sources:doc ? [doc.id] : [], mode:'local-demo',
    reply:'Hi '+input.name+',\n\n'+(doc?.text || 'Thanks for reaching out. A support reviewer will follow up.')};
}

function saveDemo(ticket, expected) {
  const current = readDemo();
  const existing = current.find(t => t.id === ticket.id);
  if (existing?.version !== expected) throw Object.assign(new Error('This ticket changed. Review the latest version.'),{status:409});
  const updated = {...ticket,version:(expected || 0)+1};
  localStorage.setItem(storageKey,JSON.stringify([updated,...current.filter(t => t.id !== ticket.id)]));
  return updated;
}

function resetView(view) {
  mailbox = view;
  page = 1;
  selected = null;
  element('search').value = '';
  element('priority').value = '';
}

async function create(event) {
  event.preventDefault();
  if (composing) return;
  const form = element('compose-form');
  const fields = new FormData(form);
  const input = Object.fromEntries([...fields].map(([key,value]) => [key,value.trim()]));
  input.name ||= 'Customer';
  if (!input.subject || !input.message) { element('compose-status').textContent = 'Enter a subject and message.'; return; }
  if (JSON.stringify(input) !== previousInput) requestKey = crypto.randomUUID();
  previousInput = JSON.stringify(input);
  composing = true;
  const controls = [...form.querySelectorAll('button,input,textarea')];
  controls.forEach(control => control.disabled = true);
  element('compose-status').textContent = 'Preparing draft…';
  try {
    const next = demo ? saveDemo({...input,...demoDraft(input),status:'needs-review',id:'T-'+requestKey,createdAt:new Date().toISOString()},undefined) :
      (await api('/api/triage','POST',{...input,requestId:requestKey})).ticket;
    tickets = [next,...tickets.filter(t => t.id !== next.id)];
    resetView('inbox');
    element('sort').value = 'new';
    selected = next.id;
    previousInput = null;
    form.reset();
    element('compose').close();
    render();
    notice('Conversation created.');
  } catch (err) { element('compose-status').textContent = err.message; }
  finally {
    composing = false;
    controls.forEach(control => control.disabled = false);
  }
}

async function change(action) {
  const t = tickets.find(item => item.id === selected);
  if (!t || busy.has(t.id)) return;
  const reply = element('reply').value;
  const version = edits.get(t.id)?.version ?? t.version;
  if (action === 'approve' && !reply.trim()) { notice('Write a reply before approving.'); return; }
  if (action === 'regenerate' && edits.has(t.id) && !confirm('Replace your unsaved draft?')) return;
  const editsToSave = {reply};
  if (action === 'approve') editsToSave.status = 'approved';
  if (action === 'move') {
    editsToSave.status = ['approved','waiting'].includes(t.status) ? 'needs-review' : 'waiting';
    if (t.status === 'approved') delete editsToSave.reply;
  }
  busy.add(t.id);
  drawDetails();
  try {
    let updated;
    if (action === 'regenerate') updated = demo ? saveDemo({...t,...demoDraft(t)},version) :
      await api('/api/tickets/'+t.id+'/regenerate','POST',{version});
    else updated = demo ? saveDemo({...t,...editsToSave},version) :
      await api('/api/tickets/'+t.id,'PATCH',{...editsToSave,version});
    tickets = tickets.map(item => item.id === t.id ? updated : item);
    edits.delete(t.id);
    notice(({approve:'Reply approved and resolved.', save:'Draft saved.', regenerate:'New draft saved.', move:statusNames[updated.status]+'.'})[action]);
  } catch (err) {
    if (err.status === 409) {
      try {
        await load();
        const edit = edits.get(t.id);
        if (edit) info('Your unsaved draft', 'Another change was saved first. Copy your text before closing to review the latest version.\n\n'+edit.reply);
        edits.delete(t.id);
      } catch (reloadError) { notice(reloadError.message); return; }
    }
    notice(err.message);
  } finally { busy.delete(t.id); render(); }
}

for (const [view,title] of Object.entries(mailboxNames)) {
  const button = node('button',title,'nav-item');
  button.dataset.view = view;
  button.append(node('span','','nav-count'));
  button.onclick = () => { resetView(view); render(); };
  element('mailboxes').append(button);
}
element('demo-banner').hidden = !demo;
element('reset-demo').onclick = async () => {
  if (!confirm('Reset sample conversations and discard your demo changes?')) return;
  try {
    localStorage.removeItem(storageKey);
    edits.clear();
    resetView('inbox');
    await start();
    notice('Demo reset.');
  } catch (err) { notice(err.message); }
};
element('dashboard-date').textContent = new Date().toLocaleDateString(undefined,{dateStyle:'full'});
element('search').oninput = element('sort').onchange = element('priority').onchange = () => { page = 1; render(); };
element('previous').onclick = () => { page--; render(); };
element('next').onclick = () => { page++; render(); };
element('help').onclick = () => info('Inbox help','New conversation creates a draft for review. Move a conversation to Waiting while you need a response. Approve & resolve records your decision. Reopen it from Resolved to edit again.');
element('new-ticket').onclick = () => { element('compose-status').textContent = ''; element('compose').showModal(); };
element('cancel').onclick = () => element('compose').close();
element('compose').oncancel = event => { if (composing) event.preventDefault(); };
element('compose-form').onsubmit = create;
element('close-detail').onclick = () => { selected = null; render(); };
for (const id of ['save','approve','move','regenerate']) element(id).onclick = () => change(id);
element('reply').oninput = () => {
  const ticket = tickets.find(t => t.id === selected);
  if (element('reply').value === ticket.reply) edits.delete(selected);
  else edits.set(selected,{reply:element('reply').value,version:ticket.version});
  element('draft-state').textContent = edits.has(selected) ? 'Unsaved changes' : 'Ready for review';
};
element('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(element('reply').value); notice('Reply copied.'); }
  catch { element('reply').select(); notice('Reply selected. Use your keyboard to copy.'); }
};
element('insert-source').onclick = () => {
  const doc = articles(tickets.find(t => t.id === selected))[0];
  if (!doc) return;
  const citation = demo ? doc.title+' ('+doc.id+')' : doc.title+' — '+location.origin+'/knowledge/'+doc.id;
  const box = element('reply');
  if (box.value.includes(citation)) { notice('Source already included.'); return; }
  if (box.value.length+citation.length+2 > box.maxLength) { notice('Draft is too long to insert the source.'); return; }
  box.value += '\n\n'+citation;
  box.oninput();
  box.focus();
};
window.addEventListener('beforeunload', event => {
  if (edits.size || composing) { event.preventDefault(); event.returnValue = ''; }
});
async function start() {
  try {
    await load();
    if (!matchMedia('(max-width:850px)').matches) selected = tickets.filter(t => matches(t,'inbox')).sort(compare)[0]?.id;
    render();
  } catch (err) {
    const retry = node('button','Retry loading inbox','edit-button');
    retry.onclick = start;
    element('ticket-list').replaceChildren(node('p',err.message),retry);
  }
}
start();
