import React, { createContext, useContext, useState, useEffect } from 'react';

const ThemeContext = createContext();

export const useTheme = () => {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
};

export const ThemeProvider = ({ children }) => {
  const [theme, setTheme] = useState(() => {
    let initialTheme = 'light';
    try {
      initialTheme = localStorage.getItem('medidocs_theme') || 'light';
    } catch (error) {
      console.warn('Could not read saved theme preference:', error);
    }

    // Apply the theme before the first browser paint to prevent a light
    // background flash while React effects are waiting to run.
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('dark', initialTheme === 'dark');
    }
    return initialTheme;
  });

  useEffect(() => {
    try {
      localStorage.setItem('medidocs_theme', theme);
    } catch (error) {
      console.warn('Could not persist theme preference:', error);
    }
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  const toggleTheme = () => {
    setTheme(prev => prev === 'light' ? 'dark' : 'light');
  };

  const value = {
    theme,
    toggleTheme,
    isDark: theme === 'dark'
  };

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
};

export default ThemeContext;
