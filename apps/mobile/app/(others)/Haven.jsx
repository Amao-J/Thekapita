import WebModule from '../../components/WebModule.jsx';

export default function HavenScreen() {
  return (
    <WebModule
      title="Haven"
      icon="🏠"
      tint="#EFF6FF"
      blurb="Find property with a verified Certificate of Occupancy, and pay through escrow instead of cash."
      webPage="haven.html"
      bullets={[
        "Verified listings and title checks",
        "Book inspections with licensed agents",
        "Escrow-protected purchase payments",
      ]}
    />
  );
}
