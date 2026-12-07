import WebModule from '../../components/WebModule.jsx';

export default function CareScreen() {
  return (
    <WebModule
      title="Care"
      icon="🩺"
      tint="#FDF2F8"
      blurb="See licensed doctors by video and get e-prescriptions you can fill at partner pharmacies."
      webPage="care.html"
      bullets={[
        "Verified, licensed specialists",
        "Encrypted video consultations",
        "E-prescriptions and pharmacy delivery",
      ]}
    />
  );
}
