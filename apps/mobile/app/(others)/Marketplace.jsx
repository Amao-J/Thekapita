import WebModule from '../../components/WebModule.jsx';

export default function MarketplaceScreen() {
  return (
    <WebModule
      title="Marketplace"
      icon="🛍️"
      tint="#FDF4FF"
      blurb="Buy and sell from verified merchants. Every order is held in escrow until you confirm delivery."
      webPage="marketplace.html"
      bullets={[
        "Verified stores and escrow-protected checkout",
        "Pay from your theKapita wallet",
        "Track orders and confirm delivery",
      ]}
    />
  );
}
