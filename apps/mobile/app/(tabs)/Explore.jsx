
import { useMemo } from 'react';
import { View, StyleSheet } from 'react-native';
import { Text } from '../../components/Text.jsx';
import { useTheme } from '../../theme/ThemeProvider.jsx';

export default function ExploreScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <View style={styles.container}>
      <Text style={styles.title}>Explore</Text>
    </View>
  );
}

function createStyles(colors) {
  return StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
  },
  title: {
    fontSize: 24,
    fontWeight: '600',
    color: colors.ink,
  },
});
}
