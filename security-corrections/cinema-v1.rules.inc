// Emulator candidate only. Insert inside the M01 documents match.
    // Cinema is invisible to legacy node listeners. No client restore path.
    function cinemaPath(uid,id) {
      return /databases/$(database)/documents/users/$(uid)/cinemaRecords/$(id);
    }
    function deletionPath(uid,id) {
      return /databases/$(database)/documents/users/$(uid)/cinemaMarkers/$(id);
    }
    function usePath(uid,op) {
      return /databases/$(database)/documents/users/$(uid)/cinemaUsed/$(op);
    }
    function freshUse(uid,id,op,kind,rev) {
      let path = usePath(uid,op);
      return op is string && op.matches('^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
        && !exists(path) && getAfter(path).data == {'id':id,'kind':kind,'rev':rev};
    }
    // A single-use token prevents replay. A client-created token cannot
    // establish independent outcome evidence for recovery.
    match /users/{uid}/cinemaUsed/{op} {
      allow create: if isOwner(uid) && (
        (request.resource.data.kind == 'upsert'
          && !exists(deletionPath(uid,request.resource.data.id))
          && getAfter(cinemaPath(uid,request.resource.data.id)).data.meta.opId == op
          && getAfter(cinemaPath(uid,request.resource.data.id)).data.rev == request.resource.data.rev)
        || (request.resource.data.kind == 'delete'
          && getAfter(deletionPath(uid,request.resource.data.id)).data.revisions[0].opId == op
          && getAfter(deletionPath(uid,request.resource.data.id)).data.rev == request.resource.data.rev));
    }
    function cinemaIdentity(uid,id,t,s,k) {
      let detail = t in ['cinema_rating','cinema_episode_rating','cinema_season','cinema_season_rating',
        'cinema_unfinished','cinema_viewing','cinema_relationship','cinema_rewatch','cinema_match','cinema_override'];
      let suffix = k.replace('%','%25').replace('/','%2F');
      return isDocumentId(id) && k is string && k.size() > 0 && s.uid == uid
        && ((detail && s.store == 'details' && s.keys().hasOnly(['uid','store','titleId','titleCreatedAt'])
          && s.titleId.matches('^[a-zA-Z0-9_-]+$') && isTimestampString(s.titleCreatedAt)
          && id == t + ':' + s.titleId + ':' + s.titleCreatedAt + ':' + suffix)
        || (!detail && s.keys().hasOnly(['uid','store']) && id == t + ':' + suffix
          && ((s.store == 'library' && t in ['cinema_preset','cinema_filters'])
          || (s.store == 'notebook' && t in ['cinema_journal','cinema_art_ref','cinema_technique',
            'cinema_person_pref','cinema_assessment','cinema_character','cinema_upcoming']))));
    }
    function cinemaParent(uid,id,at) {
      let parent = getAfter(nodePath(uid,id)).data;
      return isDocumentId(id) && parent.id == id && parent.type in ['movie','series']
        && supportedRecord(parent) && parent.createdAt == at && !markerActiveAfter(uid,id);
    }
    function cinemaValue(uid,t,s,k,v) {
      return (t == 'cinema_rewatch' && k == 'title' && v == true)
        || (v is map
        && ((t == 'cinema_match' && k == 'tmdb' && v.keys().hasOnly(['mediaType','tmdbId'])
              && v.tmdbId is int && v.tmdbId > 0 && v.mediaType in ['movie','tv'])
          || (t == 'cinema_override' && v.keys().hasOnly(['value','base'])
              && k in ['originalTitle','overview','year','releaseDate','runTime','genres','subgenres','moods','originalLanguage','languages','productionCountries','regions','industries','directors','actors','creators','cinematographers','editors','producers','composers','sourceType','platforms']
              && v.keys().hasAll(['value','base']))
          || (t == 'cinema_season' && v.keys().hasOnly(['seasonNumber','name','status'])
              && k.matches('^[0-9]+$') && !('viewings' in v))
          || (t == 'cinema_season_rating' && v.keys().hasOnly(['season','entry'])
              && v.season.matches('^[0-9]+$') && v.entry.keys().hasOnly(['id','viewingId','watchedOn','watchedYear','ratedAt','updatedAt','note','criteria','scores'])
              && v.entry.id is string && v.entry.get('criteria',v.entry.get('scores',null)) is map
              && k == '["' + v.season + '","' + v.entry.id + '"]')
          || (t == 'cinema_unfinished' && v.keys().hasOnly(['active','note','at','watchedMinutes'])
              && k == 'title' && v.active == true)
          || (t == 'cinema_filters' && v.keys().hasOnly(['q','tab','view','sort','groups','yearFrom','yearTo','decade','runtimeMin','runtimeMax','ratingMin','ratingMax','score75Min','score75Max','favorite','wantToRewatch','watchHistory','watchCountMin','watchCountMax','lastWatchedFrom','lastWatchedTo','addedFrom','addedTo','includeAllStatuses'])
              && v.get('q','') is string)
          || (v.get('id',null) == k && (
            (t == 'cinema_rating' && v.keys().hasOnly(['id','viewingId','watchedOn','watchedYear','ratedAt','updatedAt','note','criteria','scores'])
              && v.get('criteria',v.get('scores',null)) is map)
            || (t == 'cinema_episode_rating' && v.keys().hasOnly(['id','viewingId','watchedOn','watchedYear','ratedAt','updatedAt','note','criteria','scores','seasonNumber','episodeNumber','title','status'])
              && v.seasonNumber is int && v.seasonNumber >= 0
              && v.episodeNumber is int && v.episodeNumber > 0 && v.get('criteria',v.get('scores',null)) is map)
            || (t == 'cinema_viewing' && v.keys().hasOnly(['id','scope','completed','datePrecision','watchedOn','watchedYear','displayDate','durationMinutes','seasonNumber','episodeNumber','episodeNumbers','passNumber','bulkGroupId','isRewatch','note','createdAt','updatedAt'])
              && v.get('note','') is string)
            || (t == 'cinema_relationship' && v.keys().hasOnly(['id','sourceId','targetId','type','sourceLabel','targetLabel'])
              && v.sourceId == s.titleId && isDocumentId(v.targetId)
              && v.type is string && v.type.size() > 0)
            || (t == 'cinema_journal' && v.keys().hasOnly(['id','titleId','titleCreatedAt','kind','sessionId','referenceId','writtenOn','text','quote','timestamp','context','emotion','favorite','prompts','createdAt','updatedAt','sourceEntryId','sourceField','title'])
              && v.get('text','') is string && cinemaParent(uid,v.titleId,v.titleCreatedAt))
            || (t == 'cinema_art_ref' && v.keys().hasOnly(['id','titleId','titleCreatedAt','title','techniqueIds','screenshots','timestamp','timestampSeconds','notes','observations','createdAt','updatedAt'])
              && v.techniqueIds is list && v.screenshots is list
              && (v.get('titleId',null) == null || cinemaParent(uid,v.titleId,v.titleCreatedAt)))
            || (t == 'cinema_technique' && v.keys().hasOnly(['id','name'])
              && v.name is string && v.name.size() > 0)
            || (t == 'cinema_person_pref' && v.keys().hasOnly(['id','notes','favorite'])
              && v.favorite is bool && v.notes is string)
            || (t == 'cinema_assessment' && v.keys().hasOnly(['id','key','personKey','titleId','titleCreatedAt','seasonNumber','role','contribution','value','note'])
              && k == v.key && v.personKey is string && v.value is string
              && v.get('episodeNumber',null) == null && cinemaParent(uid,v.titleId,v.titleCreatedAt))
            || (t == 'cinema_character' && v.keys().hasOnly(['id','name','favorite','portrayalKeys','portrayals','notes','personality','arc','quotes','scenes','journalIds','referenceIds'])
              && v.portrayals is list && v.portrayals.size() > 0
              && v.portrayals[0].key is string && cinemaParent(uid,v.portrayals[0].titleId,v.portrayals[0].titleCreatedAt))
            || (t == 'cinema_upcoming' && v.keys().hasOnly(['id','titleId','titleCreatedAt','region','enabledSince','deliveredKeys'])
              && ((k == 'preferences' && v.region.matches('^[A-Z]{2}$') && v.deliveredKeys is list)
              || (k != 'preferences' && k == '["' + v.titleId + '","' + v.titleCreatedAt + '"]'
                && cinemaParent(uid,v.titleId,v.titleCreatedAt))))
            || (t == 'cinema_preset' && v.keys().hasOnly(['id','name','formatId','filters'])
              && v.name is string && v.name.size() > 0
              && v.formatId is string && v.formatId.size() > 0 && v.filters.keys().hasOnly(['q','tab','view','sort','groups','yearFrom','yearTo','decade','runtimeMin','runtimeMax','ratingMin','ratingMax','score75Min','score75Max','favorite','wantToRewatch','watchHistory','watchCountMin','watchCountMax','lastWatchedFrom','lastWatchedTo','addedFrom','addedTo','includeAllStatuses']))
          ))));
    }
    function clockMap(d,value,initial) {
      return {'title':initial,'content':initial,'createdAt':initial,'type':initial,'tags':initial,'links':initial,
        'schemaVersion':initial,'meta.schemaVersion':initial,'meta.scope':initial,'meta.sourceId':initial,
        'meta.value':value,'meta.opId':value};
    }
    function validCinema(uid,id,d) {
      let m = d.meta;
      return d.keys().hasOnly(['id','type','title','content','tags','links','schemaVersion','meta',
          'rev','createdAt','updatedAt','fm','fr','baseRev','baseOpId'])
        && d.id == id && d.schemaVersion == 1 && d.schemaVersion is int
        && d.title == '' && d.content == '' && d.tags == [] && d.links == []
        && m.keys().hasOnly(['schemaVersion','scope','sourceId','opId','value']) && m.schemaVersion is int && m.schemaVersion == 1
        && d.rev is int && d.rev > 0 && d.rev <= 9007199254740991 && d.baseRev is int
        && isTimestampString(d.createdAt) && isTimestampString(d.updatedAt)
        && d.fr['meta.sourceId'] is int && d.fr['meta.sourceId'] > 0 && d.fr['meta.sourceId'] <= d.rev
        && d.fr == clockMap(d,d.rev,d.fr['meta.sourceId']) && d.fm == clockMap(d,d.updatedAt,d.createdAt)
        && cinemaIdentity(uid,id,d.type,m.scope,m.sourceId)
        && (m.scope.store != 'details' || cinemaParent(uid,m.scope.titleId,m.scope.titleCreatedAt))
        && cinemaValue(uid,d.type,m.scope,m.sourceId,m.value)
        && !existsAfter(deletionPath(uid,id)) && freshUse(uid,id,m.opId,'upsert',d.rev);
    }
    function follows(d,old) {
      return d.baseRev == old.rev && d.baseOpId == old.meta.opId && d.rev > old.rev;
    }
    match /users/{uid}/cinemaRecords/{id} {
      allow read: if isOwner(uid);
      allow create: if isOwner(uid) && request.resource.data.baseRev == 0 && request.resource.data.baseOpId == null
        && validCinema(uid,id,request.resource.data);
      allow update: if isOwner(uid) && follows(request.resource.data,resource.data)
        && request.resource.data.createdAt == resource.data.createdAt
        && request.resource.data.fr['meta.sourceId'] == resource.data.fr['meta.sourceId']
        && request.resource.data.meta.scope == resource.data.meta.scope
        && request.resource.data.meta.sourceId == resource.data.meta.sourceId
        && request.resource.data.type == resource.data.type && validCinema(uid,id,request.resource.data);
      allow delete: if isOwner(uid) && !exists(deletionPath(uid,id))
        && follows(getAfter(deletionPath(uid,id)).data,resource.data);
    }
    function validCinemaDelete(uid,id,d) {
      let p = cinemaPath(uid,id);
      return d.keys().hasOnly(['id','state','updatedAt','deletedAt','supersededAt','revisions',
          'schemaVersion','type','scope','sourceId','rev','baseRev','baseOpId','createdAt','createdRev'])
        && isTimestampString(d.createdAt) && d.createdRev is int && d.createdRev > 0 && d.createdRev <= d.rev
        && d.schemaVersion is int && d.schemaVersion == 1 && d.id == id && d.state == 'deleted'
        && d.rev is int && d.rev > 0 && d.rev <= 9007199254740991 && d.baseRev is int
        && d.deletedAt == d.updatedAt && isTimestampString(d.updatedAt) && d.supersededAt == null
        && d.revisions == [{'action':'deleted','at':d.updatedAt,'opId':d.revisions[0].opId}]
        && cinemaIdentity(uid,id,d.type,d.scope,d.sourceId)
        && !existsAfter(p) && ((!exists(p) && d.baseRev == 0 && d.baseOpId == null)
          || (exists(p) && follows(d,get(p).data)
            && d.createdAt == get(p).data.createdAt && d.createdRev == get(p).data.fr['meta.sourceId']))
        && freshUse(uid,id,d.revisions[0].opId,'delete',d.rev);
    }
    match /users/{uid}/cinemaMarkers/{id} {
      allow read: if isOwner(uid);
      allow create: if isOwner(uid) && validCinemaDelete(uid,id,request.resource.data);
    }
