// Demo home page. The ask UI is added in milestone M7; for now it only explains the demo.
export default function Home() {
  return (
    <main style={{ fontFamily: "ui-monospace, monospace", maxWidth: 640, margin: "4rem auto" }}>
      <h1>scratchrag demo</h1>
      <p>
        The portfolio of Juno Marlow, a fictional developer. The knowledge files live in{" "}
        <code>knowledge/</code>.
      </p>
    </main>
  );
}
