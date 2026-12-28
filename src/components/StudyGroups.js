import React, { useCallback, useEffect, useState } from 'react';


const StudyGroups = ({ onClose, user }) => {
  const [groups, setGroups] = useState([]);
  const [selected, setSelected] = useState(null);
  const [messages, setMessages] = useState([]);
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);

  const apiRequest = useCallback(async (path, method = 'GET', body = null) => {
    if (!user?.getIdToken) throw new Error('Sign in is required');
    const token = await user.getIdToken();
    const response = await fetch(path, {
      method,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        ...(body !== null ? { 'Content-Type': 'application/json' } : {})
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {})
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) throw new Error(result.error || `Study groups API returned HTTP ${response.status}`);
    return result;
  }, [user]);

  const loadGroups = useCallback(async () => {
    if (!user || user.isAnonymous || !user.getIdToken) return;
    setLoading(true);
    try {
      const result = await apiRequest('/api/study-groups');
      setGroups(result.data || []);
    } catch (e) { console.error('[GROUPS] load failed', e); }
    setLoading(false);
  }, [user, apiRequest]);

  const loadMessages = useCallback(async (group) => {
    try {
      const result = await apiRequest(`/api/study-groups/${encodeURIComponent(group.id)}/messages`);
      setMessages(result.data || []);
    } catch (e) { console.error('[GROUPS] messages failed', e); }
  }, [apiRequest]);

  useEffect(() => { loadGroups(); }, [loadGroups]);
  useEffect(() => { if (selected) loadMessages(selected); }, [selected, loadMessages]);

  const createGroup = async (e) => {
    e.preventDefault();
    if (!name.trim() || !user || user.isAnonymous) return;
    try {
      const result = await apiRequest('/api/study-groups', 'POST', { name: name.trim() });
      setName('');
      const group = result.data;
      setGroups(prev => [group, ...prev]);
      setSelected(group);
    } catch (e) { console.error('[GROUPS] create failed', e); }
  };

  const sendMessage = async (e) => {
    e.preventDefault();
    if (!message.trim() || !selected || !user || user.isAnonymous) return;
    try {
      await apiRequest(`/api/study-groups/${encodeURIComponent(selected.id)}/messages`, 'POST', { text: message.trim() });
      setMessage('');
      await loadMessages(selected);
    } catch (e) { console.error('[GROUPS] send failed', e); }
  };

  if (!user || user.isAnonymous) return null;
  return <div className="fixed inset-0 z-[80] bg-black/50 p-3 sm:p-6 flex items-center justify-center">
    <div className="w-full max-w-5xl max-h-[92vh] overflow-hidden rounded-2xl bg-white dark:bg-slate-900 shadow-2xl">
      <div className="p-4 border-b dark:border-slate-700 flex justify-between items-center">
        <div><h2 className="text-xl font-bold dark:text-white">Study Groups</h2><p className="text-xs text-gray-500">Private spaces for classmates to discuss and share study goals.</p></div>
        <button onClick={onClose} className="px-3 py-2 rounded-lg bg-gray-100 dark:bg-slate-800 dark:text-white">Close</button>
      </div>
      <div className="grid md:grid-cols-[280px_1fr] min-h-[560px]">
        <aside className="p-4 border-r dark:border-slate-700 overflow-y-auto">
          <form onSubmit={createGroup} className="flex gap-2 mb-4">
            <input value={name} onChange={e=>setName(e.target.value)} placeholder="New group" className="min-w-0 flex-1 rounded-lg border p-2 dark:bg-slate-800 dark:text-white" />
            <button className="px-3 rounded-lg bg-emerald-600 text-white">+</button>
          </form>
          {loading ? <p className="text-sm text-gray-500">Loading groups...</p> : groups.map(g=><button key={g.id} onClick={()=>setSelected(g)} className={'w-full text-left p-3 rounded-lg mb-2 '+(selected?.id===g.id?'bg-emerald-100 dark:bg-emerald-950/40':'bg-gray-50 dark:bg-slate-800')}><span className="font-semibold dark:text-white">{g.name}</span><span className="block text-xs text-gray-500">{g.memberIds?.length || 1} member{(g.memberIds?.length || 1)===1?'':'s'}</span></button>)}
        </aside>
        <main className="flex flex-col min-h-0">
          {!selected ? <div className="m-auto text-center p-8"><p className="font-semibold dark:text-white">Create or select a study group</p><p className="text-sm text-gray-500 mt-2">Only group members can read or post.</p></div> :
          <>
            <div className="p-4 border-b dark:border-slate-700"><h3 className="font-bold dark:text-white">{selected.name}</h3></div>
            <div className="flex-1 overflow-y-auto p-4 space-y-3 min-h-[380px]">{messages.map(m=><div key={m.id} className={'max-w-[85%] rounded-xl p-3 '+(m.userId===user.uid?'ml-auto bg-emerald-100 dark:bg-emerald-950/40':'bg-gray-100 dark:bg-slate-800')}><p className="text-xs font-semibold dark:text-white">{m.userName}</p><p className="text-sm mt-1 dark:text-slate-200">{m.text}</p></div>)}</div>
            <form onSubmit={sendMessage} className="p-4 border-t dark:border-slate-700 flex gap-2"><input value={message} onChange={e=>setMessage(e.target.value)} placeholder="Share a study note or question..." className="flex-1 rounded-xl border p-3 dark:bg-slate-800 dark:text-white" /><button className="px-5 rounded-xl bg-emerald-600 text-white font-semibold">Send</button></form>
          </>}
        </main>
      </div>
    </div>
  </div>;
};

export default StudyGroups;
