const workspaces = [
  { number: '01', title: 'Procurement', description: 'Compare supplier quotations and qualification evidence. Commit to commercial terms with both parties.', href: '/procurement', action: 'Open procurement' },
  { number: '02', title: 'Delivery & custody', description: 'Review shipments, custody attestations, receipts and quantity-level inspections.', href: '/delivery', action: 'Open delivery' },
  { number: '03', title: 'Dispute resolution', description: 'Review contested quantities, scoped panel access and recorded decisions.', href: '/disputes', action: 'Open disputes' },
  { number: '04', title: 'Procurement intelligence', description: 'Review source-linked findings and advisory model recommendations. Decisions remain with authorized people.', href: '/intelligence', action: 'Open intelligence' },
  { number: '05', title: 'Organization governance', description: 'Review organization membership, scoped authorities and management operations.', href: '/organizations', action: 'Open organizations' },
  { number: '06', title: 'Independent verification', description: 'Inspect transaction references and supporting checkpoints without relying on commercial claims.', href: '/verify', action: 'Verify a record' },
];

export default function Home() {
  return (
    <main className="page release-home">
      <header className="header">
        <a className="brand" href="/" aria-label="SuiProcure home">SuiProcure</a>
        <nav aria-label="Primary navigation">
          <a href="/procurement">Procurement</a>
          <a href="/verify">Verification</a>
          <a href="/login" className="home-primary">Wallet sign-in</a>
        </nav>
      </header>
      <section className="hero" aria-labelledby="hero-title">
        <p className="eyebrow">VERIFIED PROCUREMENT & DELIVERY NETWORK · SUI TESTNET</p>
        <h1 id="hero-title">Trust, from purchase to payment.</h1>
        <p className="intro">Connect commercial commitments, protected delivery evidence and accountable settlement in a single procurement lifecycle.</p>
        <div className="home-actions">
          <a href="/login" className="home-primary">Open your workspace</a>
          <a href="/verify" className="home-secondary">Verify a record</a>
        </div>
        <div className="home-trust" aria-label="Technology foundations">
          <span><strong>Sui</strong> · Commercial commitments</span>
          <span><strong>Walrus</strong> · Certified ciphertext</span>
          <span><strong>Seal</strong> · Scoped decryption</span>
        </div>
        <p className="notice" role="status">Testnet demonstration only. No transaction has been verified on this page. Use the verification portal to inspect a transaction and its supporting checkpoint. Cryptographic verification does not establish physical-world truth.</p>
      </section>
      <section aria-labelledby="workspaces-title" className="workspaces">
        <p className="eyebrow">ROLE-SCOPED WORKSPACES</p>
        <h2 id="workspaces-title">From sourcing to resolution</h2>
        <div className="cards">
          {workspaces.map((workspace) => (
            <article className="card" key={workspace.title}>
              <span className="workspace-number" aria-hidden="true">{workspace.number}</span>
              <h3>{workspace.title}</h3>
              <p>{workspace.description}</p>
              <a className="workspace-link" href={workspace.href}>{workspace.action} <span aria-hidden="true">→</span></a>
            </article>
          ))}
        </div>
      </section>
      <footer>
        <span>CLAY Hackathon III · Synthetic Testnet demonstration</span>
        <span>No real-value transactions · Not a production financial service</span>
      </footer>
    </main>
  );
}
