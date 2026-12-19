import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  component: Home,
});

function Home() {
  return (
    <main className="grid min-h-dvh place-items-center bg-background p-6">
      <h1>
        <img src="/brand/dotteam-wordmark.svg" alt="dotteam." width={176} height={40} />
      </h1>
    </main>
  );
}
