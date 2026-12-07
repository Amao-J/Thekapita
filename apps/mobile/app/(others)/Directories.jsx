import WebModule from '../../components/WebModule.jsx';

export default function DirectoriesScreen() {
  return (
    <WebModule
      title="Directories"
      icon="⚖️"
      tint="#F5F3FF"
      blurb="Find verified businesses and professionals, from lawyers to hospitals, and contact them directly."
      webPage="directories.html"
      bullets={[
        "Verified listings you can call or visit",
        "Search by category and location",
      ]}
    />
  );
}
