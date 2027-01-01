import React from 'react';
import { Text, View, type StyleProp, type ViewStyle } from 'react-native';
import type { Call } from './Call';
import { CallVideo } from './CallVideo';
import { useCall } from './useCall';

export interface CallViewProps {
  call: Call;
  style?: StyleProp<ViewStyle>;
  /** The name to show for a user ID. */
  name?: (userId: string) => string;
}

const GAP = 6;

/**
 * Shows everybody in a call: one other person big with your own picture in the
 * corner, or a grid. For a design of your own use `<CallVideo>`.
 */
export function CallView({ call, style, name = (id) => id }: CallViewProps) {
  useCall(call);
  const here = (id: string) => call.people[id] === 'in' || call.people[id] === 'ringing';
  const others = Object.keys(call.people).filter((id) => id !== call.me && here(id));
  const two = others.length === 1;
  const all = [...others, call.me];

  const tile = (id: string, place: ViewStyle, onTop = false) => {
    const label = name(id);
    const note = call.people[id] === 'ringing' ? ' …' : call.isMuted(id) ? ' 🔇' : '';
    return (
      <View
        key={id}
        style={[
          { overflow: 'hidden', backgroundColor: onTop ? '#374151' : '#1f2937', borderWidth: 2, borderColor: call.speaking.includes(id) ? '#10b981' : 'transparent' },
          place,
        ]}
      >
        <CallVideo call={call} userId={id} onTop={onTop} style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
          <Text style={{ color: '#fff', fontSize: onTop ? 24 : 44 }}>{[...label][0]?.toUpperCase()}</Text>
        </CallVideo>
        <Text
          numberOfLines={1}
          style={{ position: 'absolute', left: 6, bottom: 6, maxWidth: '90%', paddingHorizontal: 6, paddingVertical: 2, backgroundColor: 'rgba(0,0,0,0.65)', color: '#fff', fontSize: onTop ? 11 : 13 }}
        >
          {label + note}
        </Text>
      </View>
    );
  };

  if (two) {
    return (
      <View style={style}>
        {tile(others[0]!, { flex: 1 })}
        {tile(call.me, { position: 'absolute', right: 12, top: 12, width: 96, height: 136 }, true)}
      </View>
    );
  }
  // Two in a row from four people on; the row stays readable on a phone.
  const columns = all.length > 3 ? 2 : 1;
  const rows: string[][] = [];
  for (let i = 0; i < all.length; i += columns) rows.push(all.slice(i, i + columns));
  return (
    <View style={[{ gap: GAP }, style]}>
      {rows.map((row) => (
        <View key={row[0]} style={{ flex: 1, flexDirection: 'row', gap: GAP }}>
          {row.map((id) => tile(id, { flex: 1 }))}
        </View>
      ))}
    </View>
  );
}
