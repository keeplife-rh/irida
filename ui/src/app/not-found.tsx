import Navbar, { Arrow } from "@/components/site/Navbar";

// Any address the site does not have. It says so plainly and offers the three places that do exist.
export default function NotFound() {
  return (
    <main className="nf">
      <div className="nav-wrap"><Navbar /></div>
      <section className="nf-body" aria-labelledby="nf-h">
        <p className="nf-code">404</p>
        <h1 id="nf-h" className="nf-h">Nothing was signed <span className="dim">at this address.</span></h1>
        <p className="nf-p">The page you asked for is not on irida.run. A receipt link opens on Irida Scan, a run starts in the Playground.</p>
        <div className="price-cta">
          <a href="/" className="pill-primary">Back to the start <Arrow /></a>
          <a href="/scan" className="pill-secondary">Open Irida Scan <Arrow /></a>
        </div>
      </section>
    </main>
  );
}
