'use strict';

function line(level, message) {
  const time = new Date().toISOString().replace('T', ' ').slice(0, 19);
  return `[${time}] ${level} ${message}`;
}

module.exports = {
  info: (message) => console.log(line('INFO ', message)),
  warn: (message) => console.warn(line('WARN ', message)),
  error: (message) => console.error(line('ERROR', message)),
};
