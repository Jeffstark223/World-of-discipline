/*
 * Secretariat workspace. Every page below is backed by a real API under /api/sec; nothing is decorative.
 * Which pages you see depends on the permissions the Secretariat Lead has given you (the server enforces this too).
 */
(() => {
  'use strict';
  const W = window.WOD, P = W.pages;
  const { $, $$, esc, dt, dateOnly, icon, api, toast, modal, formModal, formHTML, readForm, showErrors, skeleton, empty, errorState, badge, pager } = W;
  let me = null;
  const can = (k) => !!me && me.permissions.includes(k);
  const isLead = () => me && me.role === 'lead';
  const A = '/api/sec';
  const CONF_OPT = () => [['general', 'General'], ...(can('confidential') ? [['confidential', 'Confidential: restricted to people with that permission']] : [])];
  const confBadge = (r) => (r.confidentiality === 'confidential' ? badge('Confidential', 'bad') : '');
  const mount = (box, cfg) => W.resource(cfg)(box, new URLSearchParams());
  const loadList = async (url) => { try { return (await api('GET', url)).items; } catch { return []; } };
  const sel = (items, label) => [['', '— none —'], ...items.map((i) => [String(i.id), label(i)])];

  /* ---------------- attachments (private files) ---------------- */
  function filesModal(type, row, canChange) {
    const m = modal({ title: `Files: ${row.title || row.name}`, size: 'lg', body: '<div id="fl">' + skeleton() + '</div>' });
    const box = $('#fl', m.el);
    async function load() {
      const d = await api('GET', `${A}/attachments?parent_type=${type}&parent_id=${row.id}`);
      box.innerHTML = `${d.items.length ? `<table class="tbl"><thead><tr><th>File</th><th>Size</th><th>Added</th><th></th></tr></thead><tbody>${d.items.map((f) => `<tr><td class="first">${icon('file')} ${esc(f.name)}</td><td>${(f.size_bytes / 1024).toFixed(0)} KB</td><td>${dt(f.created_at)}</td><td class="actions"><a class="btn btn-ghost btn-sm" href="${A}/files/${f.file_id}" download>Download</a>${canChange ? `<button class="icon-btn danger" data-del="${f.id}" aria-label="Remove file">${icon('trash')}</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p style="color:var(--muted)">No files attached yet.</p>'}
        ${canChange ? `<div style="margin-top:1rem"><input type="file" id="upf" accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.png,.jpg,.jpeg,.gif,.webp" /> <button class="btn btn-primary btn-sm" id="upb">Attach file</button><p class="help" style="margin-top:.5rem">PDF, Word, Excel, PowerPoint or an image. Files are stored privately and only opened by staff who may see this record.</p></div>` : ''}`;
    }
    m.el.addEventListener('click', async (e) => {
      try {
        const d = e.target.closest('[data-del]'); if (d && await W.confirm({ title: 'Remove file', message: 'Remove this file from the record?', confirmText: 'Remove', danger: true })) { await api('DELETE', `${A}/attachments/${d.dataset.del}`); toast('File removed'); load(); }
        if (e.target.id === 'upb') { const f = $('#upf', m.el).files[0]; if (!f) return toast('Choose a file first.', 'err'); const fd = new FormData(); fd.append('parent_type', type); fd.append('parent_id', row.id); fd.append('file', f); e.target.disabled = true; await api('POST', `${A}/attachments`, fd); toast('File attached'); load(); }
      } catch (err) { toast(err.message, 'err'); load(); }
    });
    load().catch((e) => { box.innerHTML = errorState(e); });
  }
  const fileAction = (type, canFn) => ({ name: 'files', label: 'Files', icon: 'file', run: (row) => filesModal(type, row, canFn ? canFn(row) : true) });

  /* ---------------- dashboard ---------------- */
  P.dashboard = { title: 'Dashboard', async render(box) {
    const d = await api('GET', `${A}/dashboard`);
    const card = (n, l, ico) => `<div class="card stat"><div class="n">${n}</div><div class="l">${l}</div></div>`;
    const kp = [['documents', 'Documents & reports'], ['members', 'Active members'], ['pending_actions', 'Pending action points'], ['open_programmes', 'Open registrations']].filter(([k]) => d[k] !== undefined).map(([k, l]) => card(d[k], l)).join('');
    const list = (title, items, row, link, emptyText) => items === undefined ? '' : `<div class="card card-pad"><div class="toolbar" style="margin-bottom:.6rem"><h2 style="margin:0;font-size:1.05rem">${title}</h2><span class="grow"></span><a href="#/${link}">View all</a></div>${items.length ? `<ul style="list-style:none;margin:0;padding:0">${items.map((x) => `<li style="padding:.55rem 0;border-bottom:1px solid var(--line)">${row(x)}</li>`).join('')}</ul>` : `<p style="color:var(--muted);margin:0">${emptyText}</p>`}</div>`;
    box.innerHTML = `<p class="desc" style="margin:0 0 1rem">Welcome, <b>${esc(me.name)}</b>. ${isLead() ? 'You are the Secretariat Lead.' : ''}</p>
      ${d.notifications.length ? `<div style="display:grid;gap:.6rem;margin-bottom:1.2rem">${d.notifications.map((n) => `<a class="banner ${n.level}" href="#/${n.link}" style="text-decoration:none;color:inherit"><div>${icon(n.level === 'danger' ? 'x' : 'clock')}</div><div>${esc(n.text)}</div></a>`).join('')}</div>` : ''}
      ${kp ? `<div class="stats">${kp}</div>` : ''}
      <div class="grid2" style="gap:1.2rem;align-items:start">
        ${list('Upcoming meetings', d.upcoming_meetings, (m) => `<b>${esc(m.title)}</b><br><small style="color:var(--muted)">${dateOnly(m.meeting_date)} ${esc(m.start_time || '')} ${m.venue ? '· ' + esc(m.venue) : ''}</small>`, 'meetings', 'No upcoming meetings scheduled.')}
        ${list('Pending action points', d.pending_action_list, (a) => `<b>${esc(a.description.slice(0, 80))}</b><br><small style="color:var(--muted)">${esc(a.responsible_person || 'Unassigned')} · ${a.deadline ? 'due ' + dateOnly(a.deadline) : 'no deadline'} · ${esc(a.status.replace('_', ' '))}</small>`, 'decisions', 'Nothing pending.')}
        ${list('Recent meeting minutes', d.recent_minutes, (m) => `<b>${esc(m.title)}</b> ${badge(m.status, m.status === 'finalized' ? 'ok' : 'warn')}<br><small style="color:var(--muted)">${dateOnly(m.meeting_date)}</small>`, 'minutes', 'No minutes recorded yet.')}
        ${list('Recent announcements & communications', d.recent_communications, (c) => `<b>${esc(c.title)}</b> ${badge(c.status, c.status === 'issued' ? 'ok' : '')}<br><small style="color:var(--muted)">${esc(c.comm_type)} · ${dateOnly(c.comm_date)}</small>`, 'communications', 'Nothing recorded yet.')}
        ${list('Recent registrations', d.recent_registrations, (r) => `<b>${esc(r.participant_name || '(no name)')}</b> ${badge(r.status.replace('_', ' '), r.status === 'confirmed' ? 'ok' : r.status === 'cancelled' ? 'bad' : 'warn')}<br><small style="color:var(--muted)">${esc(r.programme)} · ${dt(r.registered_at)}</small>`, 'registrations', 'No registrations yet.')}
        ${list('Recent documents', d.recent_documents, (x) => `<b>${esc(x.title)}</b><br><small style="color:var(--muted)">${esc(x.category || 'Uncategorised')} · ${dateOnly(x.doc_date)}</small>`, 'documents', 'No documents yet.')}
      </div><p style="color:var(--muted);font-size:.85rem;margin-top:1.4rem">Secretariat · Led by Min. Vycentia. You only see the areas you have been given access to.</p>`;
  } };

  /* ---------------- documents & reports ---------------- */
  P.documents = { title: 'Documents & Reports', render: (box) => mount(box, {
    endpoint: `${A}/documents`, singular: 'document', plural: 'documents', addLabel: 'New document', modalSize: 'lg', emptyIcon: 'file', noDelete: !isLead(),
    emptyText: 'Write a report here, or create the record and attach an existing PDF/Word file with the Files button.', searchPlaceholder: 'Search title, category or text',
    fields: () => [
      { name: 'title', label: 'Title', required: true, max: 200 }, { name: 'doc_type', label: 'Type', type: 'select', half: true, options: [['report', 'Report'], ['document', 'Document'], ['correspondence', 'Correspondence'], ['other', 'Other']] }, { name: 'category', label: 'Category', half: true, max: 80, placeholder: 'e.g. Finance, Council, Events' },
      { name: 'doc_date', label: 'Document date', type: 'date', required: true, half: true }, { name: 'author_name', label: 'Author', half: true, max: 120 }, { name: 'summary', label: 'Short summary', max: 500 },
      { name: 'body', label: 'Content', type: 'textarea', rows: 12, max: 100000, help: 'Optional: type the report here, and/or attach files afterwards.' }, { name: 'confidentiality', label: 'Who may see it', type: 'select', options: CONF_OPT() },
    ],
    defaults: () => ({ doc_type: 'report', doc_date: W.today(), confidentiality: 'general' }),
    filters: [{ name: 'doc_type', label: 'Type', options: [['', 'All types'], ['report', 'Reports'], ['document', 'Documents'], ['correspondence', 'Correspondence'], ['other', 'Other']] }],
    columns: [{ label: 'Document', render: (r) => `<b>${esc(r.title)}</b> ${confBadge(r)}<br><small style="color:var(--muted)">${esc(r.category || 'Uncategorised')} · by ${esc(r.author_name || '—')}</small>` }, { label: 'Type', render: (r) => esc(r.doc_type) }, { label: 'Date', render: (r) => dateOnly(r.doc_date) }],
    rowActions: [fileAction('document'), { name: 'archive', label: 'Archive', icon: 'archive', run: async (row, reload) => { if (await W.confirm({ title: 'Archive document', message: `Move "${row.title}" to the Archives?`, confirmText: 'Archive' })) { await api('POST', `${A}/documents/${row.id}/archive`); toast('Archived'); reload(); } } }],
    view: (row) => { const m = modal({ title: row.title, size: 'lg', body: `<p>${confBadge(row)} <small style="color:var(--muted)">${esc(row.doc_type)} · ${esc(row.category || 'Uncategorised')} · ${dateOnly(row.doc_date)} · ${esc(row.author_name || '')}</small></p>${row.summary ? `<p><b>${esc(row.summary)}</b></p>` : ''}<div style="white-space:pre-wrap;line-height:1.7">${esc(row.body) || '<em style="color:var(--muted)">No text content. See attached files.</em>'}</div>`, footer: '<button class="btn btn-ghost" data-files>Files</button><span class="grow"></span><button class="btn btn-ghost" data-close>Close</button>' }); $('[data-files]', m.el).onclick = () => { m.close(); filesModal('document', row, true); }; },
  }) };

  /* ---------------- meeting minutes ---------------- */
  P.minutes = { title: 'Meeting Minutes', render: (box) => mount(box, {
    endpoint: `${A}/minutes`, singular: 'minutes record', plural: 'minutes', addLabel: 'New minutes', modalSize: 'lg', emptyIcon: 'clipboard', noDelete: !isLead(), canEdit: (r) => r.status === 'draft',
    emptyText: 'Record a meeting: date, attendees and the minutes. Finalise them when they are approved.', searchPlaceholder: 'Search minutes',
    fields: async () => { const ms = await loadList(`${A}/meetings?limit=100&when=past`); return [
      { name: 'title', label: 'Title', required: true, max: 200, placeholder: 'e.g. Governing council: 5 Jan' }, { name: 'meeting_date', label: 'Meeting date', type: 'date', required: true, half: true }, { name: 'venue', label: 'Venue', half: true, max: 200 },
      ...(can('meetings') ? [{ name: 'meeting_id', label: 'Linked meeting (optional)', type: 'select', options: sel(ms, (m) => `${m.title} (${m.meeting_date})`) }] : []),
      { name: 'attendees', label: 'Attendees (one per line)', type: 'textarea', rows: 4, max: 6000 }, { name: 'body', label: 'Minutes', type: 'textarea', rows: 14, max: 200000 }, { name: 'confidentiality', label: 'Who may see it', type: 'select', options: CONF_OPT() }]; },
    toForm: (r) => ({ ...r, attendees: (r.attendees || []).join('\n'), meeting_id: r.meeting_id || '' }), defaults: () => ({ meeting_date: W.today(), confidentiality: 'general', meeting_id: '' }),
    filters: [{ name: 'status', label: 'Status', options: [['', 'All'], ['draft', 'Drafts'], ['finalized', 'Finalised']] }],
    columns: [{ label: 'Minutes', render: (r) => `<b>${esc(r.title)}</b> ${confBadge(r)}<br><small style="color:var(--muted)">${(r.attendees || []).length} attendee${(r.attendees || []).length === 1 ? '' : 's'}${r.venue ? ' · ' + esc(r.venue) : ''}</small>` }, { label: 'Date', render: (r) => dateOnly(r.meeting_date) }, { label: 'Status', render: (r) => r.status === 'finalized' ? badge('Finalised', 'ok') : badge('Draft', 'warn') }],
    rowActions: [
      { name: 'final', label: 'Finalise', icon: 'check', show: (r) => r.status === 'draft', run: async (row, reload) => { if (await W.confirm({ title: 'Finalise minutes', message: 'Finalised minutes are locked against editing. Continue?', confirmText: 'Finalise' })) { await api('POST', `${A}/minutes/${row.id}/finalize`); toast('Minutes finalised'); reload(); } } },
      { name: 'reopen', label: 'Reopen', show: (r) => r.status === 'finalized' && isLead(), run: async (row, reload) => { await api('POST', `${A}/minutes/${row.id}/reopen`); toast('Reopened for editing'); reload(); } },
      { name: 'arch', label: 'Archive', icon: 'archive', show: (r) => r.status === 'finalized', run: async (row, reload) => { if (await W.confirm({ title: 'Archive minutes', message: 'Move these finalised minutes to the Archives?', confirmText: 'Archive' })) { await api('POST', `${A}/minutes/${row.id}/archive`); toast('Archived'); reload(); } } },
      fileAction('minutes', (r) => r.status === 'draft' || isLead())],
    view: (row) => { const m = modal({ title: row.title, size: 'lg', body: `<p>${row.status === 'finalized' ? badge('Finalised ' + dt(row.finalized_at), 'ok') : badge('Draft', 'warn')} ${confBadge(row)} <small style="color:var(--muted)">${dateOnly(row.meeting_date)}${row.venue ? ' · ' + esc(row.venue) : ''}</small></p><h3 style="margin:.6rem 0 .3rem">Attendees</h3><p>${(row.attendees || []).map(esc).join(', ') || '<em style="color:var(--muted)">None recorded</em>'}</p><h3 style="margin:.6rem 0 .3rem">Minutes</h3><div style="white-space:pre-wrap;line-height:1.7">${esc(row.body) || '<em style="color:var(--muted)">Nothing written yet.</em>'}</div>${(row.decisions || []).length ? `<h3 style="margin:1rem 0 .3rem">Decisions recorded</h3><ul>${row.decisions.map((d) => `<li>${esc(d.title)}</li>`).join('')}</ul>` : ''}`, footer: '<button class="btn btn-ghost" data-files>Supporting files</button><span class="grow"></span><button class="btn btn-ghost" data-close>Close</button>' }); $('[data-files]', m.el).onclick = () => { m.close(); filesModal('minutes', row, row.status === 'draft' || isLead()); }; },
  }) };

  /* ---------------- meetings & calendar ---------------- */
  P.meetings = { title: 'Meetings & Calendar', render: (box) => mount(box, {
    endpoint: `${A}/meetings`, singular: 'meeting', plural: 'meetings', addLabel: 'Schedule meeting', modalSize: 'lg', emptyIcon: 'calendar', noDelete: !isLead(),
    emptyText: 'Schedule the first meeting, with its agenda and notice.', searchPlaceholder: 'Search meetings',
    fields: [
      { name: 'title', label: 'Meeting title', required: true, max: 200 }, { name: 'meeting_type', label: 'Type', half: true, max: 60, placeholder: 'e.g. Weekly, Governing council' }, { name: 'status', label: 'Status', type: 'select', half: true, options: [['scheduled', 'Scheduled'], ['completed', 'Completed'], ['cancelled', 'Cancelled']] },
      { name: 'meeting_date', label: 'Date', type: 'date', required: true, half: true, cols: 3 }, { name: 'start_time', label: 'Starts', type: 'time', half: true, cols: 3 }, { name: 'end_time', label: 'Ends', type: 'time', half: true, cols: 3 },
      { name: 'venue', label: 'Venue', max: 200 }, { name: 'agenda', label: 'Agenda', type: 'textarea', rows: 6, max: 20000 }, { name: 'notice', label: 'Meeting notice (text to send to members)', type: 'textarea', rows: 3, max: 5000, help: 'Records the notice. Nothing is sent automatically.' }, { name: 'notes', label: 'Notes / outcome', type: 'textarea', rows: 3, max: 20000 }],
    defaults: () => ({ status: 'scheduled', meeting_date: W.today() }),
    filters: [{ name: 'when', label: 'When', options: [['', 'All'], ['upcoming', 'Upcoming'], ['past', 'Past']] }, { name: 'status', label: 'Status', options: [['', 'Any status'], ['scheduled', 'Scheduled'], ['completed', 'Completed'], ['cancelled', 'Cancelled']] }],
    columns: [{ label: 'Meeting', render: (r) => `<b>${esc(r.title)}</b><br><small style="color:var(--muted)">${esc(r.meeting_type || '')}${r.venue ? ' · ' + esc(r.venue) : ''}</small>` }, { label: 'When', render: (r) => `${dateOnly(r.meeting_date)}<br><small style="color:var(--muted)">${esc(r.start_time || '')}${r.end_time ? '–' + esc(r.end_time) : ''}</small>` }, { label: 'Status', render: (r) => badge(r.status, r.status === 'completed' ? 'ok' : r.status === 'cancelled' ? 'bad' : 'info') }],
    rowActions: [fileAction('meeting')],
  }) };

  /* ---------------- membership ---------------- */
  P.members = { title: 'Membership Records', render: (box) => mount(box, {
    endpoint: `${A}/members`, singular: 'member', plural: 'members', addLabel: 'Add member', modalSize: 'lg', emptyIcon: 'users', noDelete: !isLead(),
    intro: can('members_sensitive') ? 'You can see members\' contact details and private notes.' : 'Contact details and private notes are hidden from your account.', emptyText: 'Add the first member record.', searchPlaceholder: 'Search name, number or department',
    fields: () => [
      { name: 'full_name', label: 'Full name', required: true, max: 160 }, { name: 'member_no', label: 'Member number', half: true, max: 30 }, { name: 'status', label: 'Status', type: 'select', half: true, options: [['active', 'Active'], ['inactive', 'Inactive']] },
      { name: 'department', label: 'Department / group', half: true, max: 80 }, { name: 'join_date', label: 'Date joined', type: 'date', half: true },
      ...(can('members_sensitive') ? [{ name: 'phone', label: 'Phone', half: true, max: 40 }, { name: 'email', label: 'Email', type: 'email', half: true, max: 254 }, { name: 'address', label: 'Address', max: 300 }, { name: 'date_of_birth', label: 'Date of birth', type: 'date', half: true }, { name: 'gender', label: 'Gender', half: true, max: 20 }, { name: 'notes', label: 'Private notes', type: 'textarea', rows: 3, max: 2000 }] : [])],
    defaults: () => ({ status: 'active' }), filters: [{ name: 'status', label: 'Status', options: [['', 'All'], ['active', 'Active'], ['inactive', 'Inactive']] }],
    columns: [{ label: 'Member', render: (r) => `<b>${esc(r.full_name)}</b><br><small style="color:var(--muted)">${esc(r.member_no || 'no number')}</small>` }, { label: 'Department', render: (r) => esc(r.department || '—') }, { label: 'Contact', render: (r) => r.restricted ? '<small style="color:var(--muted)">Restricted</small>' : esc(r.phone || r.email || '—') }, { label: 'Status', render: (r) => badge(r.status, r.status === 'active' ? 'ok' : '') }],
  }) };

  /* ---------------- communications ---------------- */
  P.communications = { title: 'Communications', render: (box) => mount(box, {
    endpoint: `${A}/communications`, singular: 'communication', plural: 'communications', addLabel: 'New communication', modalSize: 'lg', emptyIcon: 'megaphone', noDelete: !isLead(),
    intro: 'Prepare and keep a record of announcements, notices, bulletins and correspondence. Nothing is sent from here: no email or messaging service is connected.', emptyText: 'Draft the first announcement or log an official letter.', searchPlaceholder: 'Search communications',
    fields: () => [
      { name: 'title', label: 'Title / subject', required: true, max: 200 }, { name: 'comm_type', label: 'Type', type: 'select', half: true, options: [['announcement', 'Announcement'], ['notice', 'Notice'], ['bulletin', 'Bulletin'], ['correspondence', 'Official correspondence'], ['internal', 'Internal communication']] }, { name: 'direction', label: 'Direction', type: 'select', half: true, options: [['outgoing', 'Outgoing'], ['incoming', 'Incoming'], ['internal', 'Internal']] },
      { name: 'comm_date', label: 'Date', type: 'date', required: true, half: true }, { name: 'reference_no', label: 'Reference number', half: true, max: 60 }, { name: 'audience', label: 'Audience', half: true, max: 200, placeholder: 'e.g. All members, Choir' }, { name: 'counterparty', label: 'Recipient / sender', half: true, max: 200 },
      { name: 'body', label: 'Content', type: 'textarea', rows: 10, max: 50000 }, { name: 'status', label: 'Status', type: 'select', half: true, options: [['draft', 'Draft'], ['approved', 'Approved'], ['issued', 'Issued']] }, { name: 'confidentiality', label: 'Who may see it', type: 'select', half: true, options: CONF_OPT() }],
    defaults: () => ({ comm_type: 'announcement', direction: 'outgoing', status: 'draft', comm_date: W.today(), confidentiality: 'general' }),
    filters: [{ name: 'comm_type', label: 'Type', options: [['', 'All types'], ['announcement', 'Announcements'], ['notice', 'Notices'], ['bulletin', 'Bulletins'], ['correspondence', 'Correspondence'], ['internal', 'Internal']] }, { name: 'status', label: 'Status', options: [['', 'Any status'], ['draft', 'Draft'], ['approved', 'Approved'], ['issued', 'Issued']] }],
    columns: [{ label: 'Communication', render: (r) => `<b>${esc(r.title)}</b> ${confBadge(r)}<br><small style="color:var(--muted)">${esc(r.comm_type)} · ${esc(r.direction)}${r.reference_no ? ' · ' + esc(r.reference_no) : ''}</small>` }, { label: 'Date', render: (r) => dateOnly(r.comm_date) }, { label: 'Status', render: (r) => badge(r.status, r.status === 'issued' ? 'ok' : r.status === 'approved' ? 'info' : '') }],
    rowActions: [fileAction('communication')],
  }) };

  /* ---------------- decisions & action points ---------------- */
  P.decisions = { title: 'Decisions & Action Points', async render(box, params) {
    const tab = (params && params.get('tab')) || 'actions';
    box.innerHTML = `<div class="tabs" style="display:flex;gap:.4rem;margin-bottom:1.2rem">${[['actions', 'Action points'], ['decisions', 'Decisions']].map(([k, l]) => `<button class="btn ${k === tab ? 'btn-primary' : 'btn-ghost'}" data-tab="${k}">${l}</button>`).join('')}</div><div id="dBody"></div>`;
    $$('[data-tab]', box).forEach((b) => b.onclick = () => { location.hash = '#/decisions?tab=' + b.dataset.tab; });
    const body = $('#dBody', box);
    const ST = { pending: ['Pending', 'warn'], in_progress: ['In progress', 'info'], completed: ['Completed', 'ok'] };
    if (tab === 'decisions') return mount(body, {
      endpoint: `${A}/decisions`, singular: 'decision', plural: 'decisions', addLabel: 'Record decision', modalSize: 'lg', emptyIcon: 'check', noDelete: !isLead(), emptyText: 'Record decisions made in meetings so they can be tracked.',
      fields: async () => { const [ms, mn] = await Promise.all([can('meetings') ? loadList(`${A}/meetings?limit=100`) : [], can('minutes') ? loadList(`${A}/minutes?limit=100`) : []]); return [
        { name: 'title', label: 'Decision', required: true, max: 300 }, { name: 'decided_on', label: 'Date decided', type: 'date', required: true, half: true }, { name: 'description', label: 'Details', type: 'textarea', rows: 5, max: 10000 },
        ...(ms.length ? [{ name: 'meeting_id', label: 'Meeting', type: 'select', half: true, options: sel(ms, (m) => `${m.title} (${m.meeting_date})`) }] : []), ...(mn.length ? [{ name: 'minutes_id', label: 'Minutes', type: 'select', half: true, options: sel(mn, (m) => `${m.title} (${m.meeting_date})`) }] : [])]; },
      toForm: (r) => ({ ...r, meeting_id: r.meeting_id || '', minutes_id: r.minutes_id || '' }), defaults: () => ({ decided_on: W.today(), meeting_id: '', minutes_id: '' }),
      columns: [{ label: 'Decision', render: (r) => `<b>${esc(r.title)}</b>` }, { label: 'Date', render: (r) => dateOnly(r.decided_on) }],
      view: (row) => modal({ title: row.title, size: 'lg', body: `<p><small style="color:var(--muted)">Decided ${dateOnly(row.decided_on)}</small></p><div style="white-space:pre-wrap;line-height:1.7">${esc(row.description) || '<em style="color:var(--muted)">No details.</em>'}</div><h3 style="margin:1rem 0 .4rem">Action points</h3>${(row.actions || []).length ? `<ul>${row.actions.map((a) => `<li>${esc(a.description)} — <small>${esc(a.responsible_person || 'unassigned')} · ${esc(a.status.replace('_', ' '))}</small></li>`).join('')}</ul>` : '<p style="color:var(--muted)">None linked yet.</p>'}`, footer: '<button class="btn btn-ghost" data-close>Close</button>' }),
    });
    return mount(body, {
      endpoint: `${A}/actions`, singular: 'action point', plural: 'action points', addLabel: 'Add action point', modalSize: 'lg', emptyIcon: 'clipcheck', noDelete: !isLead(), emptyText: 'Assign the first action point, with a responsible person and a deadline.', searchPlaceholder: 'Search action points or people',
      fields: async () => { const ds = await loadList(`${A}/decisions?limit=100`); return [
        { name: 'description', label: 'Action point', type: 'textarea', rows: 3, required: true, max: 2000 }, { name: 'responsible_person', label: 'Responsible person', half: true, max: 120 }, { name: 'status', label: 'Status', type: 'select', half: true, options: [['pending', 'Pending'], ['in_progress', 'In progress'], ['completed', 'Completed']] },
        { name: 'assigned_on', label: 'Date assigned', type: 'date', required: true, half: true }, { name: 'deadline', label: 'Deadline', type: 'date', half: true }, ...(ds.length ? [{ name: 'decision_id', label: 'Related decision', type: 'select', options: sel(ds, (d) => d.title) }] : []), { name: 'notes', label: 'Notes', type: 'textarea', rows: 3, max: 5000 }]; },
      toForm: (r) => ({ ...r, decision_id: r.decision_id || '' }), defaults: () => ({ status: 'pending', assigned_on: W.today(), decision_id: '' }),
      filters: [{ name: 'status', label: 'Status', options: [['', 'All'], ['pending', 'Pending'], ['in_progress', 'In progress'], ['completed', 'Completed']] }, { name: 'overdue', label: 'Overdue', options: [['', 'Any deadline'], ['1', 'Overdue only']] }],
      columns: [{ label: 'Action', render: (r) => `<b>${esc(r.description.slice(0, 90))}</b><br><small style="color:var(--muted)">${esc(r.responsible_person || 'Unassigned')}</small>` }, { label: 'Deadline', render: (r) => r.deadline ? `${dateOnly(r.deadline)}${r.status !== 'completed' && r.deadline < W.today() ? ' ' + badge('Overdue', 'bad') : ''}` : '—' }, { label: 'Status', render: (r) => badge(...ST[r.status]) }],
      rowActions: [{ name: 'upd', label: 'Update', icon: 'edit', run: (row, reload) => formModal({ title: 'Progress update', fields: [{ name: 'status', label: 'Status', type: 'select', options: [['pending', 'Pending'], ['in_progress', 'In progress'], ['completed', 'Completed']] }, { name: 'note', label: 'Update note', type: 'textarea', rows: 3, max: 1000 }], values: { status: row.status }, submitText: 'Save update', onSave: async (v) => { await api('POST', `${A}/actions/${row.id}/update`, v); toast('Update recorded'); reload(); } }) }],
      view: async (row) => { const a = await api('GET', `${A}/actions/${row.id}`); modal({ title: 'Action point', size: 'lg', body: `<p style="white-space:pre-wrap"><b>${esc(a.description)}</b></p><p>${badge(...ST[a.status])} <small style="color:var(--muted)">${esc(a.responsible_person || 'Unassigned')} · assigned ${dateOnly(a.assigned_on)}${a.deadline ? ' · due ' + dateOnly(a.deadline) : ''}</small></p>${a.notes ? `<p style="white-space:pre-wrap">${esc(a.notes)}</p>` : ''}<h3 style="margin:1rem 0 .4rem">Progress updates</h3>${a.updates.length ? a.updates.map((u) => `<div style="padding:.5rem 0;border-bottom:1px solid var(--line)"><small style="color:var(--muted)">${dt(u.created_at)} · ${esc(u.author_name)} · ${esc(u.status_after.replace('_', ' '))}</small><div style="white-space:pre-wrap">${esc(u.note)}</div></div>`).join('') : '<p style="color:var(--muted)">No updates yet.</p>'}`, footer: '<button class="btn btn-ghost" data-close>Close</button>' }); },
    });
  } };

  /* ---------------- attendance ---------------- */
  P.attendance = { title: 'Attendance', async render(box) {
    const st = { q: '', from: '', to: '', page: 1 };
    box.innerHTML = `<div class="toolbar"><input class="input" id="aq" type="search" placeholder="Search session or person" style="max-width:240px" aria-label="Search"><label style="display:flex;gap:.3rem;align-items:center;font-size:.85rem">From <input class="input" id="a1" type="date" style="max-width:150px"></label><label style="display:flex;gap:.3rem;align-items:center;font-size:.85rem">To <input class="input" id="a2" type="date" style="max-width:150px"></label>
      <span class="grow"></span><button class="btn btn-ghost" id="asum">Summary</button><a class="btn btn-ghost" href="${A}/attendance/export.csv" download>${icon('download')} Export all</a><button class="btn btn-primary" id="anew">${icon('plus')} New session</button></div><div id="alist"></div>`;
    const list = $('#alist', box);
    async function load() {
      const q = new URLSearchParams({ page: st.page }); for (const k of ['q', 'from', 'to']) if (st[k]) q.set(k, st[k]);
      const d = await api('GET', `${A}/attendance/sessions?${q}`);
      list.innerHTML = d.items.length ? `<div class="tablewrap"><table class="tbl"><thead><tr><th>Session</th><th>Date</th><th>Present</th><th></th></tr></thead><tbody>${d.items.map((s) => `<tr data-id="${s.id}"><td class="first"><b>${esc(s.title)}</b></td><td>${dateOnly(s.session_date)}</td><td>${s.present} of ${s.recorded} recorded</td><td class="actions"><button class="btn btn-primary btn-sm" data-a="rec">Record attendance</button><a class="btn btn-ghost btn-sm" href="${A}/attendance/export.csv?session_id=${s.id}" download>CSV</a><button class="icon-btn" data-a="edit" aria-label="Edit session">${icon('edit')}</button>${isLead() ? `<button class="icon-btn danger" data-a="del" aria-label="Delete session">${icon('trash')}</button>` : ''}</td></tr>`).join('')}</tbody></table></div>${pager(d, 'session')}` : empty('users', 'No attendance recorded', 'Create a session for a meeting or activity, then record who attended.', '');
      $$('[data-pg]', list).forEach((b) => b.onclick = () => { st.page = Number(b.dataset.pg); load(); }); list._items = d.items;
    }
    const sessionForm = (s) => formModal({ title: s ? 'Edit session' : 'New attendance session', fields: [{ name: 'title', label: 'Meeting or activity', required: true, max: 200 }, { name: 'session_date', label: 'Date', type: 'date', required: true }, { name: 'notes', label: 'Notes', type: 'textarea', rows: 2, max: 2000 }], values: s || { session_date: W.today() }, onSave: async (v) => { const r = s ? await api('PUT', `${A}/attendance/sessions/${s.id}`, v) : await api('POST', `${A}/attendance/sessions`, v); toast('Saved'); await load(); if (!s) recorder(r); } });
    async function recorder(s) {
      const full = await api('GET', `${A}/attendance/sessions/${s.id}`); const members = can('members') ? await loadList(`${A}/members?limit=200&status=active`) : [];
      let rows = full.records.map((r) => ({ member_id: r.member_id, attendee_name: r.attendee_name, status: r.status }));
      const m = modal({ title: `Attendance: ${full.title}`, size: 'lg', body: `<div class="grid2" style="gap:1rem;align-items:start"><div><h3 style="margin:0 0 .5rem;font-size:1rem">Add people</h3>${members.length ? `<input class="input" id="mq" type="search" placeholder="Search members" aria-label="Search members"><div id="mres" style="max-height:230px;overflow:auto;margin:.5rem 0"></div>` : '<p style="color:var(--muted);font-size:.9rem">The member register is not available to your account: add people by name.</p>'}<div style="display:flex;gap:.5rem"><input class="input" id="gn" placeholder="Visitor / guest name" maxlength="160"><button class="btn btn-ghost" id="gadd">Add</button></div></div>
        <div><h3 style="margin:0 0 .5rem;font-size:1rem">Recorded <span id="cnt"></span></h3><div id="rows" style="max-height:340px;overflow:auto"></div></div></div><div class="inline-error" data-top hidden style="margin-top:1rem"></div>`, footer: '<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" id="rsave">Save attendance</button>' });
      const paint = () => { $('#cnt', m.el).textContent = `(${rows.length})`; $('#rows', m.el).innerHTML = rows.length ? rows.map((r, i) => `<div style="display:flex;gap:.5rem;align-items:center;padding:.35rem 0;border-bottom:1px solid var(--line)"><span style="flex:1;min-width:0">${esc(r.attendee_name)}</span><select class="input" data-i="${i}" style="max-width:120px" aria-label="Status of ${esc(r.attendee_name)}">${['present', 'late', 'excused', 'absent'].map((s) => `<option ${r.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select><button class="icon-btn danger" data-rm="${i}" aria-label="Remove">${icon('x')}</button></div>`).join('') : '<p style="color:var(--muted)">Nobody added yet.</p>'; };
      const paintRes = () => { const el = $('#mres', m.el); if (!el) return; const t = ($('#mq', m.el).value || '').toLowerCase(); const have = new Set(rows.map((r) => r.member_id)); el.innerHTML = members.filter((x) => !have.has(x.id) && x.full_name.toLowerCase().includes(t)).slice(0, 40).map((x) => `<button class="btn btn-ghost btn-sm" style="width:100%;justify-content:flex-start;margin-bottom:.25rem" data-mid="${x.id}">+ ${esc(x.full_name)}</button>`).join('') || '<small style="color:var(--muted)">No matches</small>'; };
      paint(); paintRes(); if ($('#mq', m.el)) $('#mq', m.el).oninput = paintRes;
      m.el.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-mid]'); if (b) { const x = members.find((z) => z.id === Number(b.dataset.mid)); rows.push({ member_id: x.id, attendee_name: x.full_name, status: 'present' }); paint(); paintRes(); }
        if (e.target.id === 'gadd') { const v = $('#gn', m.el).value.trim(); if (v) { rows.push({ member_id: null, attendee_name: v, status: 'present' }); $('#gn', m.el).value = ''; paint(); } }
        const rm = e.target.closest('[data-rm]'); if (rm) { rows.splice(Number(rm.dataset.rm), 1); paint(); paintRes(); }
        if (e.target.id === 'rsave') { try { await api('PUT', `${A}/attendance/sessions/${s.id}/records`, { records: rows }); toast('Attendance saved'); m.close(); load(); } catch (err) { const t = $('[data-top]', m.el); t.textContent = err.message; t.hidden = false; } }
      });
      m.el.addEventListener('change', (e) => { if (e.target.dataset.i !== undefined) rows[Number(e.target.dataset.i)].status = e.target.value; });
    }
    async function summary() {
      const q = new URLSearchParams(); if (st.from) q.set('from', st.from); if (st.to) q.set('to', st.to); const d = await api('GET', `${A}/attendance/summary?${q}`);
      modal({ title: 'Attendance summary', size: 'lg', body: `<p style="color:var(--muted)">${d.sessions} session${d.sessions === 1 ? '' : 's'}${st.from || st.to ? ' in the selected dates' : ''}.</p>${d.people.length ? `<table class="tbl"><thead><tr><th>Person</th><th>Present</th><th>Late</th><th>Excused</th><th>Absent</th><th>Recorded</th></tr></thead><tbody>${d.people.map((p) => `<tr><td class="first">${esc(p.name)}</td><td>${p.present}</td><td>${p.late}</td><td>${p.excused}</td><td>${p.absent}</td><td>${p.recorded}</td></tr>`).join('')}</tbody></table>` : '<p>No attendance recorded yet.</p>'}`, footer: '<button class="btn btn-ghost" data-close>Close</button>' });
    }
    box.addEventListener('click', async (e) => {
      if (e.target.closest('#anew')) return sessionForm(null); if (e.target.closest('#asum')) return summary();
      const b = e.target.closest('[data-a]'); if (!b) return; const s = list._items.find((x) => x.id === Number(b.closest('tr').dataset.id));
      try { if (b.dataset.a === 'rec') return recorder(s); if (b.dataset.a === 'edit') return sessionForm(s); if (b.dataset.a === 'del' && await W.confirm({ title: 'Delete session', message: 'Delete this session and its attendance list?', confirmText: 'Delete', danger: true })) { await api('DELETE', `${A}/attendance/sessions/${s.id}`); toast('Deleted'); load(); } } catch (err) { toast(err.message, 'err'); }
    });
    let t; $('#aq', box).oninput = (e) => { clearTimeout(t); t = setTimeout(() => { st.q = e.target.value.trim(); st.page = 1; load(); }, 250); }; $('#a1', box).onchange = (e) => { st.from = e.target.value; load(); }; $('#a2', box).onchange = (e) => { st.to = e.target.value; load(); };
    await load();
  } };

  /* ---------------- archives ---------------- */
  P.archives = { title: 'Archives', async render(box) {
    const st = { q: '', kind: '', category: '', page: 1 };
    box.innerHTML = `<div class="toolbar"><input class="input" id="rq" type="search" placeholder="Search the archive" style="max-width:260px" aria-label="Search the archive"><select class="input" id="rk" style="max-width:170px" aria-label="Kind"><option value="">Documents & minutes</option><option value="document">Documents only</option><option value="minutes">Minutes only</option></select><select class="input" id="rc" style="max-width:190px" aria-label="Category"><option value="">All categories</option></select><span class="grow"></span><button class="btn btn-primary" id="rnew">${icon('plus')} Add older record</button></div><div id="rl"></div>`;
    const list = $('#rl', box); let loadedCats = false;
    async function load() {
      const q = new URLSearchParams({ page: st.page }); for (const k of ['q', 'kind', 'category']) if (st[k]) q.set(k, st[k]);
      const d = await api('GET', `${A}/archives?${q}`);
      if (!loadedCats) { loadedCats = true; d.categories.forEach((c) => { const o = document.createElement('option'); o.value = c; o.textContent = c; $('#rc', box).appendChild(o); }); }
      list._items = d.items;
      list.innerHTML = d.items.length ? `<div class="tablewrap"><table class="tbl"><thead><tr><th>Record</th><th>Kind</th><th>Date</th><th></th></tr></thead><tbody>${d.items.map((x, i) => `<tr data-i="${i}"><td class="first"><b>${esc(x.title)}</b> ${confBadge(x)}<br><small style="color:var(--muted)">${esc(x.category || '')}</small></td><td>${x.kind === 'minutes' ? 'Minutes' : 'Document'}</td><td>${dateOnly(x.record_date)}</td><td class="actions"><button class="btn btn-ghost btn-sm" data-a="view">Open</button>${x.kind === 'document' ? '<button class="btn btn-ghost btn-sm" data-a="files">Files</button>' : ''}<button class="btn btn-ghost btn-sm" data-a="restore">Restore</button></td></tr>`).join('')}</tbody></table></div>${pager(d, 'record')}` : empty('archive', 'The archive is empty', 'Archived documents and finalised minutes are kept here, searchable by title, category and date.');
      $$('[data-pg]', list).forEach((b) => b.onclick = () => { st.page = Number(b.dataset.pg); load(); });
    }
    list.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-a]'); if (!b) return; const x = list._items[Number(b.closest('tr').dataset.i)]; const path = x.kind === 'minutes' ? 'minutes' : 'documents';
      try {
        if (b.dataset.a === 'restore') { await api('POST', `${A}/archives/${path}/${x.id}/restore`); toast('Restored'); return load(); }
        if (b.dataset.a === 'files') return filesModal('document', { id: x.id, title: x.title }, false);
        const r = await api('GET', `${A}/archives/${path}/${x.id}`);
        modal({ title: r.title, size: 'lg', body: `<p>${confBadge(r)} <small style="color:var(--muted)">${x.kind === 'minutes' ? 'Minutes' : 'Document'} · ${dateOnly(x.record_date)}</small></p>${(r.attendees || []).length ? `<p><b>Attendees:</b> ${r.attendees.map(esc).join(', ')}</p>` : ''}${r.summary ? `<p><b>${esc(r.summary)}</b></p>` : ''}<div style="white-space:pre-wrap;line-height:1.7">${esc(r.body) || '<em style="color:var(--muted)">No text content.</em>'}</div>`, footer: '<button class="btn btn-ghost" data-close>Close</button>' });
      } catch (err) { toast(err.message, 'err'); }
    });
    $('#rnew', box).onclick = () => formModal({ title: 'Add an older record to the archive', size: 'lg', fields: [{ name: 'title', label: 'Title', required: true, max: 200 }, { name: 'category', label: 'Category', half: true, max: 80 }, { name: 'doc_date', label: 'Record date', type: 'date', required: true, half: true }, { name: 'summary', label: 'Summary', max: 500 }, { name: 'body', label: 'Content', type: 'textarea', rows: 8, max: 100000 }, { name: 'confidentiality', label: 'Who may see it', type: 'select', options: CONF_OPT() }], values: { doc_date: W.today(), confidentiality: 'general' }, onSave: async (v) => { await api('POST', `${A}/archives/documents`, v); toast('Added to the archive'); load(); } });
    let t; $('#rq', box).oninput = (e) => { clearTimeout(t); t = setTimeout(() => { st.q = e.target.value.trim(); st.page = 1; load(); }, 250); }; $('#rk', box).onchange = (e) => { st.kind = e.target.value; st.page = 1; load(); }; $('#rc', box).onchange = (e) => { st.category = e.target.value; st.page = 1; load(); };
    await load();
  } };

  /* ---------------- registrations (shared engine) ---------------- */
  P.registrations = { title: 'Registrations', render: W.regManager({ base: `${A}/registrations`, isAdmin: false }) };

  /* ---------------- payment verification (needs the "Verify registration payments" permission) ---------------- */
  P.payments = { title: 'Payment verification', render: W.payVerifier({ base: `${A}/payment-verification` }) };

  /* ---------------- platform management ---------------- */
  P.platforms = { title: 'Platform Management', render: (box) => mount(box, {
    endpoint: `${A}/platforms`, singular: 'platform', plural: 'platforms', addLabel: 'Add platform', emptyIcon: 'link', noDelete: !isLead(),
    intro: 'A register of the communication and management platforms the Secretariat is authorised to use (groups, pages, accounts, mailing lists), who manages each one, and what it is for. This page does not connect to or control any platform, and passwords or keys must never be written here.',
    emptyText: 'Add the first platform, for example a WhatsApp group or the church social media page.', searchPlaceholder: 'Search platforms',
    fields: [{ name: 'name', label: 'Platform name', required: true, max: 120 }, { name: 'platform_type', label: 'Type', half: true, max: 60, placeholder: 'e.g. WhatsApp, Facebook, Email' }, { name: 'status', label: 'Status', type: 'select', half: true, options: [['active', 'Active'], ['inactive', 'Inactive']] },
      { name: 'url', label: 'Link', type: 'url' }, { name: 'handle', label: 'Account / group name', half: true, max: 120 }, { name: 'managed_by', label: 'Managed by', half: true, max: 120 }, { name: 'purpose', label: 'Purpose', type: 'textarea', rows: 3, max: 2000 }, { name: 'notes', label: 'Notes', type: 'textarea', rows: 3, max: 2000, help: 'Do NOT write passwords or access keys here.' }],
    defaults: () => ({ status: 'active' }), filters: [{ name: 'status', label: 'Status', options: [['', 'All'], ['active', 'Active'], ['inactive', 'Inactive']] }],
    columns: [{ label: 'Platform', render: (r) => `<b>${esc(r.name)}</b><br><small style="color:var(--muted)">${esc(r.platform_type || '')}${r.handle ? ' · ' + esc(r.handle) : ''}</small>` }, { label: 'Managed by', render: (r) => esc(r.managed_by || '—') }, { label: 'Status', render: (r) => badge(r.status, r.status === 'active' ? 'ok' : '') }],
  }) };

  /* ---------------- team (Lead only) ---------------- */
  P.team = { title: 'Team & Access', async render(box) {
    const d = await api('GET', `${A}/team`); const mods = d.modules;
    box.innerHTML = `<p class="desc" style="margin:0 0 1rem">Add Secretariat staff and choose exactly which areas each person can use. Confidential records and members\' private details need their own permission. Staff cannot delete records.</p><div class="toolbar"><span class="grow"></span><button class="btn btn-primary" id="tnew">${icon('plus')} Add staff member</button></div>
      <div class="tablewrap"><table class="tbl"><thead><tr><th>Person</th><th>Role</th><th>Access</th><th>Last sign-in</th><th></th></tr></thead><tbody>${d.items.map((u) => `<tr data-id="${u.id}"><td class="first"><b>${esc(u.name)}</b><br><small style="color:var(--muted)">${esc(u.email)}</small></td><td>${u.role === 'lead' ? badge('Lead', 'info') : badge('Staff', '')} ${u.is_active ? '' : badge('Disabled', 'bad')}</td><td><small>${u.role === 'lead' ? 'Everything' : (u.permissions.map((p) => esc(mods[p] || p)).join(', ') || 'Nothing yet')}</small></td><td>${u.last_login_at ? dt(u.last_login_at) : 'Never'}</td><td class="actions"><button class="icon-btn" data-a="edit" aria-label="Edit access">${icon('edit')}</button></td></tr>`).join('')}</tbody></table></div>`;
    const form = (u) => formModal({ title: u ? `Access for ${u.name}` : 'Add staff member', size: 'lg',
      fields: [{ name: 'name', label: 'Full name', required: true, max: 120, half: true }, { name: 'email', label: 'Email', type: 'email', required: true, half: true, max: 254 }, { name: 'password', label: u ? 'New password (leave empty to keep the current one)' : 'Temporary password', type: 'password', required: !u, max: 100, help: 'At least 10 characters with letters and numbers. Share it privately; they can change it under My account.' },
        ...Object.entries(mods).map(([k, l]) => ({ name: 'perm_' + k, label: l, type: 'checkbox', help: k === 'confidential' || k === 'members_sensitive' ? 'Sensitive: give only when needed.' : undefined })), ...(u && u.role !== 'lead' ? [{ name: 'is_active', label: 'Account is active', type: 'checkbox' }] : [])],
      values: u ? { ...u, password: '', ...Object.fromEntries(Object.keys(mods).map((k) => [`perm_${k}`, u.permissions.includes(k)])) } : {},
      async onSave(v) { const permissions = Object.keys(mods).filter((k) => v['perm_' + k]); const body = { name: v.name, email: v.email, permissions }; if (v.password) body.password = v.password; if (u) { if (u.role !== 'lead') body.is_active = v.is_active; await api('PUT', `${A}/team/${u.id}`, body); } else await api('POST', `${A}/team`, body); toast('Saved'); P.team.render(box); } });
    $('#tnew', box).onclick = () => form(null);
    box.onclick = (e) => { const b = e.target.closest('[data-a="edit"]'); if (b) form(d.items.find((x) => x.id === Number(b.closest('tr').dataset.id))); };
  } };

  P.audit = { title: 'Audit log', async render(box) {
    box.innerHTML = `<p class="desc" style="margin:0 0 1rem">A record of who did what in the Secretariat workspace, registrations, Bookshop and payments.</p><div class="toolbar"><input class="input" id="uq" type="search" placeholder="Search actions, people or details" style="max-width:320px" aria-label="Search"></div><div id="ul"></div>`;
    async function load(q) { const d = await api('GET', `${A}/audit?limit=100${q ? '&q=' + encodeURIComponent(q) : ''}`); $('#ul', box).innerHTML = d.items.length ? `<div class="tablewrap"><table class="tbl"><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Details</th></tr></thead><tbody>${d.items.map((a) => `<tr><td>${dt(a.created_at)}</td><td>${esc(a.actor_name || a.actor_type)}<br><small style="color:var(--muted)">${esc(a.actor_type)}</small></td><td>${esc(a.action)}</td><td><small>${esc(a.details)}</small></td></tr>`).join('')}</tbody></table></div>` : empty('list', 'Nothing recorded', 'No matching activity.'); }
    let t; $('#uq', box).oninput = (e) => { clearTimeout(t); t = setTimeout(() => load(e.target.value.trim()), 250); }; await load('');
  } };

  P.account = { title: 'My account', render(box) {
    box.innerHTML = `<div class="card card-pad" style="max-width:520px"><h2>Change password</h2><form id="pw" novalidate>${formHTML([{ name: 'current_password', label: 'Current password', type: 'password' }, { name: 'new_password', label: 'New password', type: 'password', help: 'At least 10 characters, with letters and numbers.' }])}<div class="inline-error" data-top hidden></div><button class="btn btn-primary" type="submit">Change password</button></form></div>`;
    const f = $('#pw', box); f.onsubmit = async (e) => { e.preventDefault(); const top = $('[data-top]', f); top.hidden = true; try { await api('POST', `${A}/auth/change-password`, readForm(f, [{ name: 'current_password' }, { name: 'new_password' }])); toast('Password changed. Other devices were signed out.'); f.reset(); } catch (err) { if (!showErrors(f, err) || !err.fields) { top.textContent = err.message; top.hidden = false; } } };
  } };

  /* ---------------- shell ---------------- */
  const NAV = () => [['dashboard', 'Dashboard', 'dashboard'], ['documents', 'Documents & Reports', 'file', 'documents'], ['minutes', 'Meeting Minutes', 'clipboard', 'minutes'], ['meetings', 'Meetings & Calendar', 'calendar', 'meetings'], ['members', 'Membership Records', 'users', 'members'], ['attendance', 'Attendance', 'check', 'attendance'], ['communications', 'Communications', 'megaphone', 'communications'], ['registrations', 'Registrations', 'clipcheck', 'registrations'], ['payments', 'Payment verification', 'coins', 'payment_verification'], ['decisions', 'Decisions & Actions', 'list', 'decisions'], ['archives', 'Archives', 'archive', 'archives'], ['platforms', 'Platform Management', 'link', 'platforms'], ['team', 'Team & Access', 'shield', '#lead'], ['audit', 'Audit log', 'list', '#lead'], ['account', 'My account', 'user']]
    .filter(([, , , perm]) => !perm || (perm === '#lead' ? isLead() : can(perm)));
  let token = 0;
  function buildNav() {
    $('#nav').innerHTML = NAV().map(([k, l, i]) => `<a href="#/${k}" data-k="${k}">${icon(i)}<span>${l}</span></a>`).join('') + `<div class="sep"></div><button type="button" id="logout">${icon('logout')}<span>Log out</span></button>`;
    $('#viewSite').innerHTML = `${icon('ext')} View website`; $('#menuBtn').innerHTML = icon('menu');
  }
  async function route() {
    const [path, qs] = (location.hash.slice(1) || '/dashboard').split('?'); let key = path.replace(/^\//, '');
    const allowed = NAV().map((n) => n[0]); if (!allowed.includes(key)) key = 'dashboard';
    const page = P[key]; const my = ++token;
    document.body.classList.remove('nav-open');
    $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.k === key));
    $('#pageTitle').textContent = page.title; document.title = `${page.title} — WOD Secretariat`;
    const view = $('#view'); const fresh = view.cloneNode(false); view.replaceWith(fresh); fresh.innerHTML = skeleton();
    try { if (my === token) await page.render(fresh, new URLSearchParams(qs || '')); } catch (e) { if (my === token) fresh.innerHTML = errorState(e); }
    if (qs && my === token) history.replaceState(null, '', '#/' + key);
  }
  async function boot() {
    try { const r = await api('GET', `${A}/auth/me`); me = r.user; W.state.admin = me; } catch { location.replace('/secretariat/login.html'); return; }
    $('#meName').textContent = me.name; $('#meEmail').textContent = me.role === 'lead' ? 'Secretariat Lead' : 'Secretariat staff'; $('#meAvatar').textContent = me.name.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
    buildNav(); $('#boot').hidden = true; $('#shell').hidden = false;
    $('#menuBtn').onclick = () => document.body.classList.toggle('nav-open'); $('#overlay').onclick = () => document.body.classList.remove('nav-open');
    $('#logout').onclick = async () => { try { await api('POST', `${A}/auth/logout`); } finally { location.replace('/secretariat/login.html'); } };
    document.addEventListener('click', (e) => { const r = e.target.closest('[data-retry]'); if (r && !e.target.closest('[data-tbl],[data-grid],[data-list]')) route(); });
    window.addEventListener('hashchange', route); route();
  }
  boot();
})();
