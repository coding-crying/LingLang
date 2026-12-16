import { ConnectionState, Track, createLocalAudioTrack, type LocalAudioTrack, type Room } from 'livekit-client';

/** Publish a muted track before enabling PTT. setMicrophoneEnabled(false)
 * alone creates no track, so otherwise the first press pays capture + publish. */
export async function prepareMutedMicrophone(
  room: Room,
  create: () => Promise<LocalAudioTrack> = createLocalAudioTrack,
): Promise<void> {
  if (room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track) return;
  const track = await create();
  try {
    if (room.state !== ConnectionState.Connected) throw new Error('Microphone preparation disconnected');
    await track.mute();
    await room.localParticipant.publishTrack(track, { source: Track.Source.Microphone });
    if (room.state !== ConnectionState.Connected) {
      await room.localParticipant.unpublishTrack(track);
      throw new Error('Microphone preparation disconnected');
    }
  } catch (error) {
    track.stop();
    throw error;
  }
}
