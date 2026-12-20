import deployment from "@/lib/deployment.json";
import { MarketTradeClient } from "./MarketTradeClient";

export function generateStaticParams() {
  return deployment.markets.map((m) => ({ slug: m.slug }));
}

export default async function MarketDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return <MarketTradeClient slug={slug} />;
}
