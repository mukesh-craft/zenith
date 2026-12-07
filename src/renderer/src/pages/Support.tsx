import { useState } from 'react'

export default function Support() {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [subject, setSubject] = useState('')
  const [message, setMessage] = useState('')
  const [category, setCategory] = useState('general')

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
  }

  const statusItems = [
    { label: 'API Services', desc: 'OpenAI, Anthropic, Groq, etc.', status: 'Operational' },
    { label: 'Web Browsing', desc: 'Yahoo & Google Finance', status: 'Operational' },
    { label: 'Database', desc: 'Local SQLite storage', status: 'Operational' },
  ]

  return (
    <div className="max-w-4xl mx-auto pb-20 md:pb-0">
      <h2 className="font-display text-[22px] font-semibold text-ivory tracking-tight mb-6">Support</h2>

      <div className="resp-stack-12 grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Left Column */}
        <div className="flex flex-col gap-4">
          {/* FAQ */}
          <div className="bg-slate border border-hairline rounded-lg p-5">
            <div className="flex items-center gap-2 mb-4">
              <span className="material-symbols-outlined text-[18px] text-brass">help</span>
              <h3 className="text-[14px] font-semibold text-ivory font-body">FAQ</h3>
            </div>
            <div className="space-y-3">
              {[
                { q: 'How do I connect my API key?', a: 'Go to Settings and select your provider.' },
                { q: 'Is my data secure?', a: 'Yes. All data stays on your device.' },
                { q: 'What models are supported?', a: 'OpenAI, Anthropic, Google, Groq, OpenRouter, and any OpenAI-compatible endpoint.' },
                { q: 'Can I use this for trading?', a: 'No. Zenith provides research and analysis only.' },
              ].map((faq, i) => (
                <div key={i} className="border-b border-hairline pb-3 last:border-0 last:pb-0">
                  <p className="text-[13px] font-medium text-ivory font-body mb-1">{faq.q}</p>
                  <p className="text-[12px] text-fog font-body">{faq.a}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Resources */}
          <div className="bg-slate border border-hairline rounded-lg p-5">
            <div className="flex items-center gap-2 mb-4">
              <span className="material-symbols-outlined text-[18px] text-brass">library_books</span>
              <h3 className="text-[14px] font-semibold text-ivory font-body">Resources</h3>
            </div>
            <div className="space-y-1">
              {[
                { icon: 'description', label: 'Documentation', desc: 'User guide & tutorials' },
                { icon: 'code', label: 'API Reference', desc: 'Developer documentation' },
                { icon: 'newspaper', label: 'Changelog', desc: 'Latest updates & features' },
                { icon: 'group', label: 'Community', desc: 'Join our Discord server' },
              ].map((item, i) => (
                <a key={i} href="#" className="flex items-center gap-3 p-2 rounded-[6px] hover:bg-white/[0.04] transition-colors group">
                  <span className="material-symbols-outlined text-[18px] text-fog group-hover:text-brass transition-colors">{item.icon}</span>
                  <div>
                    <p className="text-[13px] text-ivory group-hover:text-brass transition-colors font-body truncate">{item.label}</p>
                    <p className="text-[11px] text-ash font-body">{item.desc}</p>
                  </div>
                </a>
              ))}
            </div>
          </div>

          {/* Status */}
          <div className="bg-slate border border-hairline rounded-lg p-5">
            <div className="flex items-center gap-2 mb-4">
              <span className="material-symbols-outlined text-[18px] text-brass">status_check</span>
              <h3 className="min-w-0 truncate text-[14px] font-semibold text-ivory font-body">System Status</h3>
            </div>
            <div className="space-y-2">
              {statusItems.map((item) => (
                <div key={item.label} className="flex flex-col gap-0.5 p-3 bg-ink rounded-[6px] border border-hairline">
                  <div className="flex items-center justify-between">
                    <span className="min-w-0 truncate text-[12px] font-medium text-ivory font-body">{item.label}</span>
                    <span className="flex shrink-0 items-center gap-1 text-[10px] font-medium text-gain bg-gain/10 px-2 py-0.5 rounded-full font-body">
                      <span className="w-1.5 h-1.5 rounded-full bg-gain shrink-0" />
                      {item.status}
                    </span>
                  </div>
                  <span className="text-[10px] text-ash font-body">{item.desc}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right Column — Contact Form */}
        <div className="lg:col-span-2">
          <div className="bg-slate border border-hairline rounded-lg p-6">
            <h3 className="text-[14px] font-semibold text-ivory font-body mb-4">Contact Support</h3>
            <p className="text-[12px] text-fog font-body mb-4 bg-ink border border-hairline rounded-[6px] px-3 py-2">
              Support center coming soon — this form isn't connected yet.
            </p>
            <form onSubmit={handleSubmit} className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[12px] text-fog font-body mb-1.5">Name</label>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      required
                      placeholder="Your name"
                      className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory placeholder:text-ash font-body focus:border-brass"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] text-fog font-body mb-1.5">Email</label>
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      required
                      placeholder="your@email.com"
                      className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory placeholder:text-ash font-body focus:border-brass"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[12px] text-fog font-body mb-1.5">Category</label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory font-body focus:border-brass"
                  >
                    <option value="general">General Inquiry</option>
                    <option value="bug">Bug Report</option>
                    <option value="feature">Feature Request</option>
                    <option value="api">API / Provider Issue</option>
                    <option value="security">Security Concern</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[12px] text-fog font-body mb-1.5">Subject</label>
                  <input
                    type="text"
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    required
                    placeholder="Brief description of your issue"
                    className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory placeholder:text-ash font-body focus:border-brass"
                  />
                </div>

                <div>
                  <label className="block text-[12px] text-fog font-body mb-1.5">Message</label>
                  <textarea
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    required
                    rows={5}
                    placeholder="Describe your issue in detail..."
                    className="w-full bg-ink border border-hairline rounded-[6px] px-3 py-2.5 text-[13px] text-ivory placeholder:text-ash font-body focus:border-brass resize-none"
                  />
                </div>

                <button type="submit" disabled className="btn-brass w-full py-2.5 rounded-[6px] text-[14px] font-body font-medium flex items-center justify-center gap-2 opacity-50 cursor-not-allowed">
                  <span className="material-symbols-outlined text-[18px]">hourglass_empty</span>
                  Coming Soon
                </button>
              </form>
            </div>
        </div>
      </div>
    </div>
  )
}
