const measures = [
        ['merge', 'COALESCE(extra.merge_best, 0)'], ['runner', 'COALESCE(progress.runner_best, 0)'], ['word', 'COALESCE(progress.word_wins, 0)'],
        ['memory', 'GREATEST(COALESCE(progress.memory_level, 1) - 1, 0)'], ['scramble', 'GREATEST(COALESCE(extra.scramble_level, 1) - 1, 0)'], ['warfare', 'COALESCE(warfare.levels_cleared, 0)'],
        ...['garden', 'slice', 'survival', 'stack', 'hoops', 'blocks'].map((game) => [game, `COALESCE(arcade.${game}, 0)`]),
      ];
      const combined = measures.map(([game, fallback]) => `COALESCE(totals.${game}, ${fallback})`).join(' + ');
      const totalScore = `(${combined} + COALESCE(multiplayer.points, 0))`;

export const ARCADE_TOTAL_SQL = totalScore;
export const ARCADE_SCORE_SELECT = `
        SELECT u.username, u.display_name, u.avatar_url, u.is_verified,
          ${totalScore} AS score, 'all' AS game
        FROM vine_users u
        LEFT JOIN vine_game_progress progress ON progress.user_id = u.id
        LEFT JOIN vine_game_extra_progress extra ON extra.user_id = progress.user_id
        LEFT JOIN vine_game_warfare_progress warfare ON warfare.user_id = progress.user_id
        LEFT JOIN (SELECT user_id, ${['garden', 'slice', 'survival', 'stack', 'hoops', 'blocks'].map((game) => {
          const score = game === 'slice'
            ? "COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(game_state, '$.points')) AS UNSIGNED), best_score)"
            : 'best_score';
          return `MAX(CASE WHEN game = '${game}' THEN ${score} ELSE 0 END) AS ${game}`;
        }).join(', ')} FROM vine_game_arcade_progress GROUP BY user_id) arcade ON arcade.user_id = progress.user_id
        LEFT JOIN (SELECT user_id, ${measures.map(([game]) =>
          `MAX(CASE WHEN game = '${game}' THEN points END) AS ${game}`).join(', ')}
          FROM vine_arcade_totals GROUP BY user_id) totals ON totals.user_id = u.id
        LEFT JOIN (
          SELECT player_id, SUM(points) AS points FROM (
            SELECT player1 AS player_id, COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(state_json, '$.scores[0]')) AS UNSIGNED), 0) AS points
            FROM vine_multiplayer_matches WHERE state_json IS NOT NULL AND status IN ('playing', 'finished')
            UNION ALL
            SELECT player2 AS player_id, COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(state_json, '$.scores[1]')) AS UNSIGNED), 0) AS points
            FROM vine_multiplayer_matches WHERE state_json IS NOT NULL AND status IN ('playing', 'finished')
          ) match_scores GROUP BY player_id
        ) multiplayer ON multiplayer.player_id = u.id
`;

export function vineCashForScore(score) {
  const points = Number(score);
  return Number.isSafeInteger(points) && points >= 0 ? Math.floor(points / 10) * 10 : 0;
}
