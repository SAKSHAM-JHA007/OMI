'use client';

import React from 'react';

interface MenuPanelProps {
  isOpen: boolean;
  onNewConversation: () => void;
  onOpenHistory: () => void;
  onOpenMemory: () => void;
  onOpenPasteEmail: () => void;
  onOpenVisionSearch: () => void;
  onClose: () => void;
}

export const MenuPanel: React.FC<MenuPanelProps> = ({
  isOpen,
  onNewConversation,
  onOpenHistory,
  onOpenMemory,
  onOpenPasteEmail,
  onOpenVisionSearch,
  onClose,
}) => {
  return (
    <div className={`menu-panel ${isOpen ? 'open' : ''}`}>
      <button
        type="button"
        onClick={() => {
          onNewConversation();
          onClose();
        }}
      >
        ✦ New conversation
      </button>

      <button
        type="button"
        onClick={() => {
          onOpenVisionSearch();
          onClose();
        }}
      >
        ◎ OMI Vision Search
      </button>

      <button
        type="button"
        onClick={() => {
          onOpenPasteEmail();
          onClose();
        }}
      >
        ✉ Paste Email (M1)
      </button>

      <button
        type="button"
        onClick={() => {
          onOpenHistory();
          onClose();
        }}
      >
        ⏱ Conversation history
      </button>

      <button
        type="button"
        onClick={() => {
          onOpenMemory();
          onClose();
        }}
      >
        ⚙ Settings & Memory (PRD §9)
      </button>

      <div className="menu-footer-signature">
        <span>OMI Agent Core</span>
        <span className="creator-sub">Engineered by Saksham Jha</span>
      </div>
    </div>
  );
};
