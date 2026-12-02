import React, { useEffect, useState } from 'react';
import { ThemeContext, THEME_COLORS, THEME_SIZES } from './theme';

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [primaryColor, setPrimaryColor] = useState<string>(() => {
    return localStorage.getItem('primaryColor') || 'Xanh dương';
  });

  const [font, setFont] = useState<string>(() => {
    return localStorage.getItem('font') || 'Inter';
  });

  const [fontSize, setFontSize] = useState<string>(() => {
    return localStorage.getItem('fontSize') || 'medium';
  });

  const [avatar, setAvatar] = useState<string>(() => {
    return localStorage.getItem('userAvatar') || '';
  });

  // Handle primary color change
  useEffect(() => {
    const root = window.document.documentElement;
    const colorConfig = THEME_COLORS.find(c => c.name === primaryColor) || THEME_COLORS[0];
    root.style.setProperty('--primary', colorConfig.hex);
    root.style.setProperty('--ring', colorConfig.hex);
    localStorage.setItem('primaryColor', primaryColor);
  }, [primaryColor]);

  // Handle font change
  useEffect(() => {
    // Load only the selected family after the first paint. Loading every theme
    // font in index.html blocked all routes on an external CSS request.
    const id = 'app-theme-font';
    let stylesheet = document.getElementById(id) as HTMLLinkElement | null;
    if (!stylesheet) {
      stylesheet = document.createElement('link');
      stylesheet.id = id;
      stylesheet.rel = 'stylesheet';
      document.head.appendChild(stylesheet);
    }
    stylesheet.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(font)}:wght@400;500;600;700&display=swap`;
    const root = window.document.documentElement;
    root.style.setProperty('--font-sans', `'${font}', sans-serif`);
    localStorage.setItem('font', font);
  }, [font]);

  // Handle font size change
  useEffect(() => {
    const root = window.document.documentElement;
    const sizeConfig = THEME_SIZES.find(s => s.id === fontSize) || THEME_SIZES[1];
    root.style.fontSize = sizeConfig.size;
    localStorage.setItem('fontSize', fontSize);
  }, [fontSize]);

  // Handle avatar change
  useEffect(() => {
    if (avatar) {
      localStorage.setItem('userAvatar', avatar);
    }
  }, [avatar]);

  return (
    <ThemeContext.Provider value={{
      primaryColor, setPrimaryColor, 
      font, setFont,
      fontSize, setFontSize,
      avatar, setAvatar
    }}>
      {children}
    </ThemeContext.Provider>
  );
};
