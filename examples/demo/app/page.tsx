import Link from "next/link";

export default function Home() {
  return (
    <main>
      <h1>next-bridge demo</h1>
      <p>Every endpoint exists twice, in app/api/go and app/api/ts. These pages call both with the same code.</p>
      <ul>
        <li><Link href="/client">Client Component</Link></li>
        <li><Link href="/rsc" prefetch={false}>Server Component</Link></li>
        <li><Link href="/direct" prefetch={false}>Direct call</Link></li>
        <li><Link href="/actions">Server Action</Link></li>
        <li><Link href="/chat">Stream in a Client Component</Link></li>
        <li><Link href="/form">Validation in a Client Component</Link></li>
        <li><Link href="/react-query" prefetch={false}>React Query</Link></li>
        <li><Link href="/swr" prefetch={false}>SWR</Link></li>
      </ul>
    </main>
  );
}
