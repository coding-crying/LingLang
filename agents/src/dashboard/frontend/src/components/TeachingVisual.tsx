// SPDX-FileCopyrightText: 2025 LiveKit, Inc.
//
// SPDX-License-Identifier: Apache-2.0
import {useState} from 'react';
import {Renderer} from '@openuidev/react-lang';
import {visualToOpenUI,type VisualEvent} from '../../../../shared/teaching-visual.js';
import {chatCardLibrary} from './ChatCard';
import './teaching-visual.css';
// The TeachingCard component (r6 design) lives in the shared chat-card OpenUI library.
export function TeachingVisual({visual}:{visual:VisualEvent}) {
  const [hidden,setHidden]=useState(false);
  if(hidden)return <button className="teaching-visual-restore" onClick={()=>setHidden(false)}>Show visual: {visual.card.title}</button>;
  return <aside className="teaching-visual" aria-label={`Visual: ${visual.card.title}`}>
    <button className="teaching-visual-close" aria-label="Hide visual" onClick={()=>setHidden(true)}>×</button>
    <Renderer library={chatCardLibrary} response={visualToOpenUI(visual.card,visual.image)} isStreaming={false} />
  </aside>;
}
