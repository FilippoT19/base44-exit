import { useEffect, useState } from 'react';
import { base44 } from '@/api/base44Client';

export default function SupportChat() {
  const [open, setOpen] = useState(false);
  const [conversation, setConversation] = useState(null);
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');

  useEffect(() => {
    if (!open || conversation) return undefined;
    let stop = () => {};
    base44.agents.createConversation({ agent_name: 'support' }).then((created) => {
      setConversation(created);
      stop = base44.agents.subscribeToConversation(created.id, (data) => setMessages(data.messages));
    });
    return () => stop();
  }, [open, conversation]);

  async function send() {
    await base44.agents.addMessage(conversation, { role: 'user', content: text });
    setText('');
  }

  if (!open) {
    return <button type="button" className="chat-toggle" onClick={() => setOpen(true)}>Questions?</button>;
  }

  return (
    <aside className="chat">
      <ul>
        {messages.map((message, index) => (
          <li key={index} className={message.role}>{message.content}</li>
        ))}
      </ul>
      <input value={text} onChange={(event) => setText(event.target.value)} placeholder="Ask about bikes or opening hours" />
      <button type="button" onClick={send} disabled={!text || !conversation}>Send</button>
    </aside>
  );
}
