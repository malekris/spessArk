CREATE TABLE IF NOT EXISTS vine_multiplayer_presence (
  user_id INT PRIMARY KEY,
  seen_at DATETIME NOT NULL,
  INDEX (seen_at)
);

CREATE TABLE IF NOT EXISTS vine_multiplayer_matches (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  player1 INT NOT NULL,
  player2 INT NOT NULL,
  game VARCHAR(20) NOT NULL,
  status VARCHAR(20) NOT NULL,
  state_json TEXT NULL,
  version INT NOT NULL DEFAULT 0,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX (player1, status),
  INDEX (player2, status)
);
