CREATE TABLE IF NOT EXISTS vine_game_plays (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  game VARCHAR(30) NOT NULL,
  session_key VARCHAR(64) NULL,
  played_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY vine_game_play_session (user_id, session_key),
  INDEX vine_game_plays_recent (id)
);
