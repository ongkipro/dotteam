import { PRODUCT_NAME } from "@dotteam/shared";

export function App() {
  return (
    <main
      style={{
        minHeight: "100dvh",
        boxSizing: "border-box",
        margin: 0,
        padding: "24px",
        backgroundColor: "#ffffff",
        color: "#0f172a",
        fontFamily:
          '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
      }}
    >
      <h1 style={{ margin: 0, fontSize: "1.5rem", fontWeight: 600 }}>
        {PRODUCT_NAME}
      </h1>
    </main>
  );
}
