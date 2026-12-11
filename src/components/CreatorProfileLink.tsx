import React, { useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { StoryCreator } from '../types';
import { useApp } from '../state/AppContext';

/** Show only stories connected by the server-issued identity, never by name. */
export function CreatorProfileLink({ creator, onOpenStory }: {
  creator: StoryCreator;
  onOpenStory: (storyId: string) => void;
}) {
  const { stories, theme } = useApp();
  const [open, setOpen] = useState(false);
  const authored = useMemo(() => creator.id
    ? stories.filter((story) => story.creator?.id === creator.id)
    : [], [creator.id, stories]);
  if (!creator.id) return null;
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={`Open ${creator.name} creator profile`} onPress={() => setOpen(true)}>
        <Text style={[styles.link, { color: theme.primary }]}>Creator profile · {authored.length} {authored.length === 1 ? 'story' : 'stories'}</Text>
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={[styles.backdrop, { backgroundColor: theme.scrim }]}>
          <View style={[styles.sheet, { backgroundColor: theme.bgElevated, borderColor: theme.border }]}>
            <View style={styles.heading}>
              <View style={styles.titleWrap}>
                <Text style={[styles.eyebrow, { color: theme.textDim }]}>CREATOR PROFILE</Text>
                <Text style={[styles.title, { color: theme.text }]}>{creator.name}</Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="Close creator profile" onPress={() => setOpen(false)}>
                <Text style={[styles.close, { color: theme.text }]}>Close</Text>
              </Pressable>
            </View>
            <Text style={[styles.count, { color: theme.textDim }]}>{authored.length} {authored.length === 1 ? 'story' : 'stories'}</Text>
            <ScrollView>
              {authored.map((story) => (
                <Pressable key={story.id} accessibilityRole="button" onPress={() => { setOpen(false); onOpenStory(story.id); }} style={[styles.row, { borderColor: theme.border }]}>
                  <Text style={[styles.storyTitle, { color: theme.text }]}>{story.title}</Text>
                  {!!story.tagline && <Text style={[styles.subtitle, { color: theme.textDim }]} numberOfLines={2}>{story.tagline}</Text>}
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  link: { fontSize: 12, fontWeight: '700', marginTop: 8 },
  backdrop: { flex: 1, justifyContent: 'center', padding: 22 },
  sheet: { borderWidth: 1, borderRadius: 20, padding: 20, maxHeight: '75%' },
  heading: { flexDirection: 'row', alignItems: 'center' },
  titleWrap: { flex: 1 },
  eyebrow: { fontSize: 10, fontWeight: '700', letterSpacing: 1.3 },
  title: { fontSize: 22, fontWeight: '700', marginTop: 4 },
  close: { padding: 8, fontSize: 13 },
  count: { fontSize: 13, marginTop: 12, marginBottom: 8 },
  row: { paddingVertical: 14, borderTopWidth: 1 },
  storyTitle: { fontSize: 15, fontWeight: '700' },
  subtitle: { marginTop: 4, fontSize: 12 },
});
