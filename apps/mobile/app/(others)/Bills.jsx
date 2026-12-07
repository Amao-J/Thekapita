import WebModule from '../../components/WebModule.jsx';

export default function BillsScreen() {
  return (
    <WebModule
      title="Bills & Pay"
      icon="🧾"
      tint="#FFF7ED"
      blurb="Electricity tokens, airtime, data, TV and more, paid straight from your wallet with an instant receipt."
      webPage="bills.html"
      bullets={[
        "Prepaid power tokens delivered instantly",
        "Split a bill and share a pay link",
        "Automatic refund if a payment fails",
      ]}
    />
  );
}
