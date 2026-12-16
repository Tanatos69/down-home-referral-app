// Pages that exist in the Figma template but whose screens haven't been downloaded yet.
export default function Placeholder({ title, children }) {
  return (
    <section className="placeholder">
      <h1>{title}</h1>
      <p>This screen is in the Figma template, but it hasn&apos;t been downloaded yet, so it isn&apos;t built.</p>
      {children}
    </section>
  )
}
